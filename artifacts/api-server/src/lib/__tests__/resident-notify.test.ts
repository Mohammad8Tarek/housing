import { describe, it, expect, vi, beforeEach } from "vitest";

// Records calls; `failWith` makes the next sends reject. A plain function
// (not vi.fn) so a rejected send is not also tracked by the mock helper.
const calls: unknown[][] = [];
let failWith: Error | null = null;
vi.mock("../../routes/push-notifications.js", () => ({
  sendPushToProfiles: async (...args: unknown[]) => {
    calls.push(args);
    if (failWith) throw failWith;
  },
  sendPushToPerson: async (...args: unknown[]) => {
    calls.push(args);
    if (failWith) throw failWith;
  },
}));
vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

const { buildStayNotification, notifyResidentHotelChange, notifyResidentStay } =
  await import("../resident-notify.js");

describe("buildStayNotification", () => {
  it("check-in names the room and bed in both languages and opens My Room", () => {
    const p = buildStayNotification(7, {
      kind: "check_in",
      roomNumber: "201",
      bedNumber: 2,
    });
    expect(p.body).toBe("You were checked in to Room 201, bed 2.");
    expect(p.bodyAr).toBe("تم تسكينك في غرفة 201، سرير 2.");
    expect(p.url).toBe("/dashboard?tab=my-room");
    expect(p.tag).toBe("stay-7");
  });

  it("transfer to another room says the room changed and names the building", () => {
    const p = buildStayNotification(7, {
      kind: "transfer",
      roomNumber: "305",
      bedNumber: null,
      buildingName: "B",
      fromRoomNumber: "201",
    });
    expect(p.title).toBe("Your room changed");
    expect(p.titleAr).toBe("تم نقلك لغرفة جديدة");
    expect(p.body).toBe("You now stay in Room 305, B.");
    expect(p.bodyAr).toBe("سكنك الجديد: غرفة 305، B.");
  });

  it("a move inside the same room is a bed change", () => {
    const p = buildStayNotification(7, {
      kind: "transfer",
      roomNumber: "201",
      bedNumber: 1,
      fromRoomNumber: "201",
    });
    expect(p.title).toBe("Your bed changed");
    expect(p.titleAr).toBe("تم تغيير سريرك");
  });

  it("a move to another hotel names the hotel, even for the same room number", () => {
    const p = buildStayNotification(7, {
      kind: "transfer",
      hotelName: "Hotel B",
      roomNumber: "201",
      bedNumber: 1,
      fromRoomNumber: "201",
    });
    expect(p.title).toBe("You moved to another hotel");
    expect(p.titleAr).toBe("تم نقلك لفندق تاني");
    expect(p.body).toBe("You now stay in Hotel B, Room 201, bed 1.");
    expect(p.bodyAr).toBe("سكنك الجديد: Hotel B، غرفة 201، سرير 1.");
    expect(p.url).toBe("/dashboard");
  });

  it("check-out names the room", () => {
    const p = buildStayNotification(7, { kind: "check_out", roomNumber: 12 });
    expect(p.body).toBe("Your stay in Room 12 has ended.");
    expect(p.bodyAr).toBe("انتهى تسكينك في غرفة 12.");
    expect(p.url).toBe("/dashboard");
  });

  it("falls back to generic text when the room is unknown", () => {
    const p = buildStayNotification(7, {
      kind: "transfer",
      roomNumber: "?",
      fromRoomNumber: "?",
    });
    expect(p.title).toBe("Your room changed");
    expect(p.body).toBe("Your room assignment changed.");
    expect(p.bodyAr).toBe("تم تغيير مكان سكنك.");
  });
});

describe("notifyResidentStay", () => {
  beforeEach(() => {
    calls.length = 0;
    failWith = null;
  });

  it("sends only to that one resident, inside the property", async () => {
    await notifyResidentStay(3, 42, { kind: "check_in", roomNumber: "9" });
    expect(calls).toHaveLength(1);
    const [propertyId, profileIds, payload] = calls[0] as [
      number,
      number[],
      { tag?: string },
    ];
    expect(propertyId).toBe(3);
    expect(profileIds).toEqual([42]);
    expect(payload.tag).toBe("stay-42");
  });

  it("sends nothing without a valid property or profile", async () => {
    await notifyResidentStay(null, 42, { kind: "check_out" });
    await notifyResidentStay(3, undefined, { kind: "check_out" });
    await notifyResidentStay(3, 0, { kind: "check_out" });
    await notifyResidentStay(Number.NaN, 42, { kind: "check_out" });
    expect(calls).toHaveLength(0);
  });

  it("never throws when delivery fails", async () => {
    failWith = new Error("push down");
    await expect(
      notifyResidentStay(3, 42, { kind: "check_out" }),
    ).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
  });
});

describe("notifyResidentHotelChange", () => {
  const from = { propertyId: 1, profileId: 5 };
  const to = { propertyId: 2, profileId: 9 };
  beforeEach(() => {
    calls.length = 0;
    failWith = null;
  });

  it("tries the old hotel's devices, then the new one's", async () => {
    await notifyResidentHotelChange(from, to, {
      kind: "transfer",
      hotelName: "Hotel B",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toEqual([from, to]);
    expect((calls[0][1] as { tag?: string }).tag).toBe("stay-9");
  });

  it("never throws when delivery fails", async () => {
    failWith = new Error("push down");
    await expect(
      notifyResidentHotelChange(from, to, { kind: "check_in" }),
    ).resolves.toBeUndefined();
  });
});
