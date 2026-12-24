/**
 * Who on the waiting list gets which free bed (lib/bed-waiting-list.ts).
 * The database side is in routes/__tests__/bed-waiting-list.test.ts.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({}));

const { matchWaitingList, waitingBedNotifications, MAX_SINGLE_ALERTS } =
  await import("../bed-waiting-list");

const person = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  profileId: `E${id}`,
  firstName: `P${id}`,
  lastName: "X",
  gender: "M",
  level: "4",
  department: "Kitchen",
  status: "UNASSIGNED",
  ...over,
});
const room = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  roomNumber: String(200 + id),
  capacity: 4,
  currentOccupancy: 0,
  status: "available",
  isActive: true,
  gender: "M",
  ...over,
});
const stay = (
  roomId: number,
  profileId: number,
  bedNumber: number | null,
  isEntireRoom = false,
) => ({ roomId, profileId, bedNumber, isEntireRoom });

function run(input: {
  people: any[];
  rooms: any[];
  stays?: any[];
  occupants?: any[];
  holds?: any[];
  settings?: any;
}) {
  const results = matchWaitingList({
    waiting: input.people.map(({ statusBlock = null, ...profile }) => ({
      entryId: profile.id,
      profile,
      statusBlock,
    })),
    rooms: input.rooms,
    stays: input.stays ?? [],
    occupants: input.occupants ?? [],
    holds: input.holds ?? [],
    policySettings: input.settings ?? {},
  });
  return (id: number) => results.get(id)!;
}

/** Room 1 with three of its four beds taken (bed 3 free). */
const threeOfFour = {
  rooms: [room(1, { currentOccupancy: 3, status: "occupied" })],
  stays: [stay(1, 11, 1), stay(1, 12, 2), stay(1, 13, 4)],
  occupants: [person(11), person(12), person(13)],
};

describe("matchWaitingList", () => {
  it("offers the bed that was left empty", () => {
    const at = run({ people: [person(1)], ...threeOfFour });
    expect(at(1).match).toMatchObject({
      roomId: 1,
      roomNumber: "201",
      bedNumber: 3,
      needsCleaning: false,
      singleOccupant: false,
    });
  });

  it("offers one bed to one person: the longest wait first", () => {
    const at = run({ people: [person(1), person(2)], ...threeOfFour });
    expect(at(1).match?.roomId).toBe(1);
    expect(at(2)).toEqual({ match: null, block: null });
  });

  it("skips past someone the bed does not suit", () => {
    const at = run({
      people: [person(1, { gender: "F" }), person(2)],
      ...threeOfFour,
    });
    expect(at(1).match).toBeNull();
    expect(at(2).match?.roomId).toBe(1);
  });

  it("keeps to the level's room size", () => {
    const at = run({ people: [person(1, { level: "2" })], ...threeOfFour });
    expect(at(1).match).toBeNull();
    const two = run({
      people: [person(1, { level: "2" })],
      rooms: [...threeOfFour.rooms, room(2, { capacity: 2 })],
      stays: threeOfFour.stays,
      occupants: threeOfFour.occupants,
    });
    expect(two(1).match?.roomId).toBe(2);
  });

  it("does not offer one empty room to a man and a woman", () => {
    const at = run({
      people: [person(1), person(2, { gender: "F" })],
      rooms: [room(1, { gender: null })],
    });
    expect(at(1).match?.bedNumber).toBe(1);
    expect(at(2).match).toBeNull();
  });

  it("follows strict department segregation when it is on", () => {
    const settings = { policyStrictDepartmentSegregation: true };
    const people = [person(1, { department: "Security" })];
    expect(run({ people, ...threeOfFour })(1).match).not.toBeNull();
    expect(run({ people, ...threeOfFour, settings })(1).match).toBeNull();
  });

  it("leaves out closed, inactive, full and whole-room-booked rooms", () => {
    const at = run({
      people: [person(1)],
      rooms: [
        room(1, { status: "maintenance" }),
        room(2, { status: "OUT_OF_ORDER" }),
        room(3, { isActive: false }),
        room(4, { currentOccupancy: 4 }),
        room(5, { currentOccupancy: 1 }),
      ],
      stays: [stay(5, 11, 1, true)],
      occupants: [person(11)],
    });
    expect(at(1).match).toBeNull();
  });

  it("leaves out beds kept for a reservation or guests", () => {
    const people = [person(1)];
    const held = [{ roomId: 1, beds: 1, bedNumber: 3 }];
    expect(run({ people, ...threeOfFour, holds: held })(1).match).toBeNull();
    const guests = [{ roomId: 1, beds: Infinity }];
    expect(
      run({ people, rooms: [room(1)], holds: guests })(1).match,
    ).toBeNull();
    // One bed of an empty room reserved: the next one is offered.
    const first = [{ roomId: 1, beds: 1, bedNumber: 1 }];
    expect(
      run({ people, rooms: [room(1)], holds: first })(1).match?.bedNumber,
    ).toBe(2);
  });

  it("counts a dirty room and says it needs cleaning", () => {
    const at = run({
      people: [person(1)],
      rooms: [room(1, { status: "dirty" })],
    });
    expect(at(1).match?.needsCleaning).toBe(true);
  });

  it("offers a room with one resident last, and says so", () => {
    const shared = {
      rooms: [room(1, { currentOccupancy: 1, status: "occupied" })],
      stays: [stay(1, 11, 1)],
      occupants: [person(11)],
    };
    const only = run({ people: [person(1)], ...shared });
    expect(only(1).match).toMatchObject({ roomId: 1, singleOccupant: true });
    const other = run({
      people: [person(1)],
      ...shared,
      rooms: [...shared.rooms, room(2, { status: "dirty" })],
    });
    expect(other(1).match).toMatchObject({ roomId: 2, singleOccupant: false });
  });

  it("explains a person no bed can suit, without using up a bed", () => {
    const at = run({
      people: [
        person(1, { contractEndDate: "2020-01-01" }),
        person(2, { statusBlock: { ar: "منقول", en: "transferred" } }),
        person(3),
      ],
      ...threeOfFour,
    });
    expect(at(1).block?.en).toContain("2020-01-01");
    expect(at(2).block?.en).toContain("transferred");
    expect(at(3).match?.roomId).toBe(1);
  });
});

describe("waitingBedNotifications", () => {
  const row = (id: number, match: any): any => ({
    entry: { id },
    profile: person(id),
    block: null,
    match,
  });
  const match = {
    roomId: 1,
    roomNumber: "201",
    buildingName: "A",
    bedNumber: 3,
    needsCleaning: true,
  };

  it("alerts only for people with a bed, once per person and room", () => {
    const n = waitingBedNotifications([row(1, match), row(2, null)], { id: 7 });
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({
      id: "waiting-bed-7-1-1",
      priority: "high",
      targetUrl: "/accommodation/waiting-list",
    });
    expect(n[0]!.descriptionAr).toContain("غرفة 201 سرير 3 (A)");
    expect(n[0]!.descriptionAr).toContain("محتاجة تنظيف");
  });

  it("folds a long list and names the hotel in All Properties", () => {
    const rows = Array.from({ length: MAX_SINGLE_ALERTS + 3 }, (_, i) =>
      row(i + 1, match),
    );
    const n = waitingBedNotifications(rows, {
      id: 7,
      name: "Taal",
      allProperties: true,
    });
    expect(n).toHaveLength(MAX_SINGLE_ALERTS + 1);
    expect(n.at(-1)!.title).toContain("3 More");
    expect(n[0]!.titleAr).toContain("(Taal)");
  });
});
