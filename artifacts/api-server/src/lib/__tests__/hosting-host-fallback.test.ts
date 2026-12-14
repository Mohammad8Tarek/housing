import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@workspace/db", () => ({ pool: { query } }));

const {
  pickLinkedRequest,
  needsFallback,
  resolveHostingFallbacks,
  fallbackFields,
} = await import("../hosting-host-fallback");
const { processHostings } =
  await import("@workspace/report-rows/processors/residents");

// Shapes taken from the taal_housing (property 1) data: hosting 10 was
// created from request SRH01-2026-0002 (visit hotel 7) but stored in
// property 1 with room 737 of property 7; its host profile id 10 was deleted.
const request5 = {
  id: 5,
  request_number: "SRH01-2026-0002",
  property_id: 1,
  visit_hotel_id: 7,
  guest_hosting_id: 10,
  profile_name: "Mohamed Tarek",
  clock_number: "10575",
  department: "IT",
  position: "IT Supervisor",
  assigned_room_id: 737,
  from_date: "2026-09-17",
};

describe("pickLinkedRequest", () => {
  const hosting = { id: 10, expectedFrom: "2026-09-17T00:00:00.000+03:00" };

  it("links a legacy hosting stored in the requesting property", () => {
    expect(pickLinkedRequest(hosting, [request5], 1)?.id).toBe(5);
  });

  it("ignores a request for another hosting id or another property", () => {
    expect(
      pickLinkedRequest(hosting, [{ ...request5, guest_hosting_id: 11 }], 1),
    ).toBeNull();
    expect(pickLinkedRequest(hosting, [request5], 2)).toBeNull();
  });

  it("ignores a request whose dates do not match (same id, other schema)", () => {
    expect(
      pickLinkedRequest(hosting, [{ ...request5, from_date: "2026-05-01" }], 1),
    ).toBeNull();
  });

  it("prefers the request whose visit hotel is this property", () => {
    const other = {
      ...request5,
      id: 9,
      property_id: 2,
      visit_hotel_id: 1,
      profile_name: "Visitor Host",
    };
    expect(pickLinkedRequest(hosting, [request5, other], 1)?.id).toBe(9);
  });
});

describe("needsFallback / fallbackFields", () => {
  it("only asks for fallbacks when a reference did not resolve", () => {
    const base = {
      id: 1,
      profileId: 1,
      roomId: 2,
      expectedFrom: null,
      hasProfile: true,
      hasRoom: true,
    };
    expect(needsFallback(base)).toBe(false);
    expect(needsFallback({ ...base, hasProfile: false })).toBe(true);
    expect(needsFallback({ ...base, hasRoom: false })).toBe(true);
    expect(needsFallback({ ...base, roomId: null, hasRoom: false })).toBe(
      false,
    );
  });

  it("marks a host profile missing only when nothing resolved it", () => {
    expect(fallbackFields(false, undefined).hostProfileMissing).toBe(true);
    expect(fallbackFields(true, undefined).hostProfileMissing).toBe(false);
  });
});

describe("resolveHostingFallbacks", () => {
  beforeEach(() => query.mockReset());

  it("fills host from the request and room from the visit hotel", async () => {
    query
      .mockResolvedValueOnce({ rows: [request5] }) // hosting_requests
      .mockResolvedValueOnce({
        rows: [
          {
            id: 7,
            schema_name: "elwaha_old",
            display_name: " Elwaha Old",
            name: " Elwaha Old",
          },
        ],
      }) // properties
      .mockResolvedValueOnce({
        rows: [
          {
            id: 737,
            room_number: "101",
            room_type: null,
            capacity: 2,
            building_name: "B",
            floor_number: "1",
          },
        ],
      }); // visit hotel rooms
    const loadProfiles = vi.fn().mockResolvedValue([]);

    const out = await resolveHostingFallbacks(
      1,
      [
        {
          id: 10,
          profileId: 10,
          roomId: 737,
          expectedFrom: "2026-09-17T00:00:00.000+03:00",
          hasProfile: false,
          hasRoom: false,
        },
      ],
      loadProfiles,
    );

    expect(loadProfiles).toHaveBeenCalledWith(["10575"]);
    expect(String(query.mock.calls[2][0])).toContain('"elwaha_old".rooms');
    const fb = out.get(10)!;
    expect(fb.hostName).toBe("Mohamed Tarek");
    expect(fb.hostClockNumber).toBe("10575");
    expect(fb.hostingRequestNumber).toBe("SRH01-2026-0002");
    expect(fb.profile).toBeNull();
    expect(fb.externalRoom).toMatchObject({
      id: 737,
      roomNumber: "101",
      propertyId: 7,
      propertyName: "Elwaha Old",
    });
    expect(fallbackFields(false, fb).hostProfileMissing).toBe(true);
  });

  it("relinks the host to the current profile with the same clock number", async () => {
    query.mockResolvedValueOnce({
      rows: [{ ...request5, visit_hotel_id: 1, assigned_room_id: null }],
    });
    const current = { id: 154, profileId: "10575", firstName: "Mohamed" };
    const out = await resolveHostingFallbacks(
      1,
      [
        {
          id: 10,
          profileId: 10,
          roomId: null,
          expectedFrom: "2026-09-17",
          hasProfile: false,
          hasRoom: false,
        },
      ],
      async () => [current],
    );
    expect(out.get(10)?.profile).toBe(current);
    expect(fallbackFields(false, out.get(10)).hostProfileMissing).toBe(false);
  });

  it("skips the lookup when every reference resolved", async () => {
    const out = await resolveHostingFallbacks(
      1,
      [
        {
          id: 3,
          profileId: 5,
          roomId: null,
          expectedFrom: null,
          hasProfile: true,
          hasRoom: false,
        },
      ],
      async () => [],
    );
    expect(out.size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it("returns no fallback instead of failing when a lookup errors", async () => {
    query.mockRejectedValueOnce(new Error("db down"));
    const out = await resolveHostingFallbacks(
      1,
      [
        {
          id: 4,
          profileId: 10,
          roomId: null,
          expectedFrom: null,
          hasProfile: false,
          hasRoom: false,
        },
      ],
      async () => [],
    );
    expect(out.size).toBe(0);
  });
});

describe("Guest Hostings report rows (processHostings)", () => {
  const ctx = (hostings: any[], extra: any = {}) =>
    ({
      ar: false,
      filterBuilding: "all",
      filterFloor: "all",
      filterStatus: "all",
      filterDepartment: "all",
      hostings,
      roomMap: {},
      empMap: {},
      filteredBuildingIds: new Set(),
      filteredFloorIds: new Set(),
      applySearchAndDate: (list: any[]) => list,
      ...extra,
    }) as any;

  it("maps host, guests and relations from the hostings list shape", () => {
    const [row] = processHostings(
      ctx(
        [
          {
            id: 5,
            profileId: 154,
            roomId: 203,
            status: "COMPLETED",
            guestsCount: 2,
            expectedFrom: "2026-05-21T00:00:00.000Z",
            expectedTo: "2026-05-22T00:00:00.000Z",
            companions: [
              { name: "Ahmed Mohamed", relation: "son", idNumber: "123" },
              { name: "Fatma Mohamed", relation: "daughter", idNumber: "987" },
            ],
          },
        ],
        {
          empMap: {
            154: {
              id: 154,
              firstName: "Mohamed",
              lastName: "Fathy",
              department: "IT",
            },
          },
          roomMap: { 203: { id: 203, roomNumber: "205" } },
        },
      ),
    );
    expect(row.hostEmployee).toBe("Mohamed Fathy");
    expect(row.hostDept).not.toBe("—");
    expect(row.guestName).toBe("Ahmed Mohamed, Fatma Mohamed");
    expect(row.relation).toBe("son, daughter");
    expect(row.guestId).toBe("123, 987");
    expect(row.roomNumber).toBe("205");
  });

  it("falls back to the request's host and the visit hotel's room", () => {
    const [row] = processHostings(
      ctx([
        {
          id: 10,
          profileId: 10,
          roomId: 737,
          status: "COMPLETED",
          guestsCount: 1,
          companions: [],
          profile: null,
          hostName: "Mohamed Tarek",
          hostDepartment: "IT",
          externalRoom: { roomNumber: "101", propertyName: "Elwaha Old" },
        },
      ]),
    );
    expect(row.hostEmployee).toBe("Mohamed Tarek");
    expect(row.hostDept).toBe("IT");
    expect(row.roomNumber).toBe("101 (Elwaha Old)");
    expect(row.guestName).toBe("1 guest(s)");
  });

  it("says the profile was deleted when nothing identifies the host", () => {
    const [row] = processHostings(
      ctx([{ id: 4, profileId: 9, status: "COMPLETED", companions: [] }]),
    );
    expect(row.hostEmployee).toBe("Deleted profile #9");
    expect(
      processHostings({
        ...ctx([{ id: 4, profileId: 9, status: "COMPLETED", companions: [] }]),
        ar: true,
      })[0].hostEmployee,
    ).toBe("ملف محذوف #9");
  });

  it("translates feminine relations correctly in Arabic", () => {
    const [row] = processHostings({
      ...ctx([
        {
          id: 5,
          profileId: 1,
          status: "COMPLETED",
          companions: [
            { name: "أحمد محمد", relation: "الابن" },
            { name: "فاطمة محمد", relation: "الابنة" },
          ],
        },
      ]),
      ar: true,
    });
    expect(row.relation).toBe("ابن, ابنة");
  });
});
