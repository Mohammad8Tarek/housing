import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({
  assignmentsTable: {},
  profilesTable: {},
  reservationsTable: {},
  roomsTable: {},
}));

const {
  combineCheckoutNotes,
  isOpenStayStatus,
  reservationIdFromNotes,
  checkoutStayInTx,
  completeStayReservationInTx,
} = await import("../stay-checkout");

describe("reservationIdFromNotes", () => {
  it("reads the reservation id written at reservation check-in", () => {
    expect(reservationIdFromNotes("حجز رقم #12")).toBe(12);
    expect(reservationIdFromNotes("حجز رقم #12 - [سرير رقم: 2]")).toBe(12);
    // policy prefix in front, transfer notes after
    expect(
      reservationIdFromNotes(
        "[استثناء] حجز رقم #345 | تم النقل من الغرفة 1 إلى الغرفة 2",
      ),
    ).toBe(345);
  });

  it("returns null when the stay did not come from a reservation", () => {
    expect(reservationIdFromNotes("")).toBeNull();
    expect(reservationIdFromNotes(null)).toBeNull();
    expect(reservationIdFromNotes("تسكين مباشر")).toBeNull();
  });
});

describe("isOpenStayStatus", () => {
  it("treats active and vacation stays as open, case-insensitively", () => {
    for (const s of ["ACTIVE", "active", "VACATION", "OCCUPIED_VACATION"])
      expect(isOpenStayStatus(s)).toBe(true);
    for (const s of ["CHECKED_OUT", "TRANSFERRED", "", null, undefined])
      expect(isOpenStayStatus(s)).toBe(false);
  });
});

describe("combineCheckoutNotes", () => {
  it("appends checkout notes the way the checkout route always did", () => {
    expect(combineCheckoutNotes("a", "b")).toBe("a | b");
    expect(combineCheckoutNotes("", "b")).toBe("b");
    expect(combineCheckoutNotes("a", "")).toBe("a");
    expect(combineCheckoutNotes(null, null)).toBe("");
  });
});

/** Minimal drizzle-like chain: every builder call returns itself; awaiting
 *  yields the next queued result. */
function fakeDb(results: any[][]) {
  const calls: string[] = [];
  const chain: any = new Proxy(
    {},
    {
      get(_t, prop: string) {
        if (prop === "then") {
          const value = results.shift() ?? [];
          return (resolve: (v: any) => void) => resolve(value);
        }
        return (..._args: any[]) => {
          calls.push(prop);
          return chain;
        };
      },
    },
  );
  return { db: chain, calls };
}

describe("checkoutStayInTx", () => {
  it("refuses a stay that is no longer open (second checkout of a double click)", async () => {
    const { db, calls } = fakeDb([[{ id: 7, status: "CHECKED_OUT" }]]);
    const r = await checkoutStayInTx(db, {
      assignmentId: 7,
      checkOutDate: "2026-12-14",
      reason: "test",
    });
    expect(r).toMatchObject({
      ok: false,
      status: 409,
      code: "ASSIGNMENT_NOT_ACTIVE",
      currentStatus: "CHECKED_OUT",
    });
    // the assignment row is read with a row lock, and nothing is written
    expect(calls).toContain("for");
    expect(calls).not.toContain("update");
  });

  it("returns 404 for a missing assignment", async () => {
    const { db } = fakeDb([[]]);
    const r = await checkoutStayInTx(db, {
      assignmentId: 7,
      checkOutDate: "2026-12-14",
      reason: "test",
    });
    expect(r).toMatchObject({ ok: false, status: 404 });
  });

  it("closes the stay, recounts the room (dirty), sets the profile LEFT and completes the reservation", async () => {
    const assignment = {
      id: 7,
      status: "ACTIVE",
      roomId: 3,
      profileId: 9,
      isEntireRoom: false,
      notes: "حجز رقم #44",
    };
    const { db, calls } = fakeDb([
      [assignment], // select assignment FOR UPDATE
      [{ id: 3, roomNumber: "101", status: "occupied" }], // room FOR UPDATE
      [{ ...assignment, status: "CHECKED_OUT" }], // update assignment
      [{ count: 0 }], // remaining in room
      [{ id: 3, roomNumber: "101", status: "dirty", currentOccupancy: 0 }], // update room
      [], // profile LEFT
      [{ id: 44, status: "COMPLETED" }], // reservation COMPLETED
    ]);
    const r = await checkoutStayInTx(db, {
      assignmentId: 7,
      checkOutDate: "2026-12-14",
      reason: "test",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.assignment.status).toBe("CHECKED_OUT");
    expect(r.room).toMatchObject({ status: "dirty", currentOccupancy: 0 });
    expect(r.reservation).toMatchObject({ id: 44, status: "COMPLETED" });
    expect(calls.filter((c) => c === "for")).toHaveLength(2);
  });

  it("keeps the profile status the caller set when profileStatus is null (HR departure)", async () => {
    const assignment = {
      id: 7,
      status: "ACTIVE",
      roomId: 3,
      profileId: 9,
      isEntireRoom: false,
      notes: "حجز رقم #44",
    };
    const { db, calls } = fakeDb([
      [assignment], // select assignment FOR UPDATE
      [{ id: 3, roomNumber: "101", status: "occupied" }], // room FOR UPDATE
      [{ ...assignment, status: "CHECKED_OUT" }], // update assignment
      [{ count: 0 }], // remaining in room
      [{ id: 3, roomNumber: "101", status: "dirty", currentOccupancy: 0 }], // update room
      [{ id: 44, status: "COMPLETED" }], // reservation COMPLETED (no profile write)
    ]);
    const r = await checkoutStayInTx(db, {
      assignmentId: 7,
      checkOutDate: "2026-12-14",
      reason: "HR Departure",
      profileStatus: null,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // assignment, room and reservation are written; the profile is not
    expect(calls.filter((c) => c === "update")).toHaveLength(3);
    expect(r.reservation).toMatchObject({ id: 44, status: "COMPLETED" });
  });
});

describe("completeStayReservationInTx", () => {
  it("completes the reservation named in the stay's notes", async () => {
    const { db, calls } = fakeDb([[{ id: 12, status: "COMPLETED" }]]);
    const r = await completeStayReservationInTx(db, {
      notes: "حجز رقم #12 | تم النقل إلى فندق: X",
      checkOutDate: "2026-12-14",
    });
    expect(r).toMatchObject({ id: 12 });
    expect(calls).toContain("update");
  });

  it("falls back to the resident's checked-in reservation when the notes name none", async () => {
    const { db, calls } = fakeDb([[{ id: 5, status: "COMPLETED" }]]);
    const r = await completeStayReservationInTx(db, {
      notes: "تصفية من الموارد البشرية (HR Departure)",
      profileId: 9,
      checkOutDate: "2026-12-14",
    });
    expect(r).toMatchObject({ id: 5 });
    expect(calls).toContain("update");
  });

  it("does nothing without a reservation id or a resident", async () => {
    const { db, calls } = fakeDb([]);
    const r = await completeStayReservationInTx(db, {
      notes: "تسكين مباشر",
      checkOutDate: "2026-12-14",
    });
    expect(r).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
