import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ pool: { query: vi.fn() } }));

const {
  addedNights,
  bookingInExtraNights,
  bookingPeriod,
  extensionDateIssue,
  holdsRoom,
  nightsBetween,
  roomClash,
} = await import("../hosting-extension");

const booking = (from: string, to: string | null, people = 1) => ({
  who: { ar: "حجز", en: "reservation" },
  from,
  to,
  people,
});

describe("extensionDateIssue", () => {
  const today = "2026-12-22";
  it("accepts a later date", () => {
    expect(extensionDateIssue("2026-12-25", "2026-12-28", today)).toBeNull();
  });
  it("refuses the same date or an earlier one", () => {
    expect(extensionDateIssue("2026-12-25", "2026-12-25", today)?.en).toMatch(
      /after 25\/12\/2026/,
    );
    expect(extensionDateIssue("2026-12-25", "2026-12-23", today)).toBeTruthy();
  });
  it("lets an overdue hosting run to today or later, not to a past day", () => {
    expect(extensionDateIssue("2026-12-15", "2026-12-20", today)?.en).toMatch(
      /in the past/,
    );
    expect(extensionDateIssue("2026-12-15", "2026-12-22", today)).toBeNull();
  });
  it("refuses a mistyped year", () => {
    expect(extensionDateIssue("2026-12-25", "2062-12-28", today)?.en).toMatch(
      /more than a year/,
    );
  });
});

describe("bookingInExtraNights", () => {
  const find = (b: ReturnType<typeof booking>, end = "2026-12-28") =>
    bookingInExtraNights([b], "2026-12-25", end, "2026-12-22");

  it("finds a booking inside the extra nights", () => {
    expect(find(booking("2026-12-27", "2026-12-30"))).toBeTruthy();
    expect(find(booking("2026-12-25T00:00:00.000Z", null))).toBeTruthy();
  });
  it("allows someone arriving the day the guests now leave", () => {
    expect(find(booking("2026-12-28", "2026-12-30"))).toBeNull();
  });
  it("ignores a booking that ends when the extension starts", () => {
    expect(find(booking("2026-12-20", "2026-12-25"))).toBeNull();
  });
  it("ignores nights that already passed for an overdue hosting", () => {
    const past = booking("2026-12-16", "2026-12-18");
    expect(
      bookingInExtraNights([past], "2026-12-15", "2026-12-24", "2026-12-22"),
    ).toBeNull();
    expect(
      bookingInExtraNights([past], "2026-12-15", "2026-12-22", "2026-12-22"),
    ).toBeNull();
  });
});

describe("roomClash", () => {
  const stay = {
    currentEnd: "2026-12-25",
    newEnd: "2026-12-28",
    today: "2026-12-22",
    hostingType: "SEPARATE_ROOM",
    guestsCount: 1,
    residents: 0,
    capacity: 4,
  };
  const incoming = booking("2026-12-26", "2026-12-27");

  it("needs a separate room to be free, whatever its capacity", () => {
    expect(roomClash([incoming], stay)).toBe(incoming);
    expect(roomClash([], stay)).toBeNull();
  });
  it("lets guests in the host's room stay while everyone fits", () => {
    const shared = { ...stay, hostingType: "SAME_ROOM", residents: 2 };
    expect(roomClash([incoming], shared)).toBeNull();
    expect(roomClash([incoming, incoming], shared)).toBe(incoming);
    const wholeRoom = booking("2026-12-26", "2026-12-27", Infinity);
    expect(roomClash([wholeRoom], shared)).toBe(wholeRoom);
  });
});

describe("addedNights", () => {
  const today = "2026-12-22";
  const before = { from: "2026-12-24", to: "2026-12-26T00:00:00.000Z" };
  const added = (from: string, to: string) =>
    addedNights(before, { from, to }, today);

  it("is empty for the same or a shorter stay", () => {
    expect(added("2026-12-24", "2026-12-26")).toEqual([]);
    expect(added("2026-12-25", "2026-12-26")).toEqual([]);
  });
  it("finds nights before and after the old stay", () => {
    expect(added("2026-12-23", "2026-12-28")).toEqual([
      { start: "2026-12-23", end: "2026-12-24" },
      { start: "2026-12-26", end: "2026-12-28" },
    ]);
  });
  it("counts the whole stay when it moves away or changes room", () => {
    expect(added("2026-12-28", "2026-12-30")).toEqual([
      { start: "2026-12-28", end: "2026-12-30" },
    ]);
    expect(added("2026-12-22", "2026-12-23")).toEqual([
      { start: "2026-12-22", end: "2026-12-23" },
    ]);
    expect(addedNights(null, before, today)).toEqual([
      { start: "2026-12-24", end: "2026-12-26" },
    ]);
  });
  it("leaves out nights that already passed", () => {
    expect(added("2026-12-10", "2026-12-26")).toEqual([
      { start: "2026-12-22", end: "2026-12-24" },
    ]);
    expect(
      addedNights(null, { from: "2026-12-10", to: "2026-12-12" }, today),
    ).toEqual([]);
  });
});

describe("holdsRoom", () => {
  it("is false only for a finished or refused hosting", () => {
    expect(["PENDING", "APPROVED", "ACTIVE"].every(holdsRoom)).toBe(true);
    expect(["COMPLETED", "rejected", "CANCELLED"].some(holdsRoom)).toBe(false);
  });
});

describe("text", () => {
  it("counts nights across a month end", () => {
    expect(nightsBetween("2026-12-30", "2027-01-02")).toBe(3);
  });
  it("shows a booking's days", () => {
    expect(bookingPeriod(booking("2026-12-26", null)).ar).toBe("من 26/12/2026");
    expect(bookingPeriod(booking("2026-12-26", "2026-12-27")).en).toBe(
      "from 26/12/2026 to 27/12/2026",
    );
  });
});
