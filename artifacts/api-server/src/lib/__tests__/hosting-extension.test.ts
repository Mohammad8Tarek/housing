import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ pool: { query: vi.fn() } }));

const {
  bookingInExtraNights,
  bookingPeriod,
  extensionDateIssue,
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
