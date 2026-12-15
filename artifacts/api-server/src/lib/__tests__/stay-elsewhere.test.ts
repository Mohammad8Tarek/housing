import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({}));
vi.mock("../logger", () => ({ logger: { warn: () => {} } }));

const { hasPersonKeys, stayElsewhereRefusal, findActiveStayInOtherProperty } =
  await import("../stay-elsewhere");

describe("stay elsewhere", () => {
  it("needs something to match the person by", () => {
    expect(hasPersonKeys({})).toBe(false);
    expect(hasPersonKeys({ nationalId: "  " })).toBe(false);
    expect(hasPersonKeys({ rowId: 4 })).toBe(false);
    expect(hasPersonKeys({ staffCode: "E1" })).toBe(true);
    expect(hasPersonKeys({ rowId: 4, rowPropertyId: 2 })).toBe(true);
  });

  it("does not look anywhere with no keys", async () => {
    expect(await findActiveStayInOtherProperty(1, {})).toBeNull();
  });

  it("names the hotel, room and bed to check out of", () => {
    const r = stayElsewhereRefusal({
      propertyId: 2,
      propertyName: "Tal Avenue",
      roomNumber: "203",
      bedNumber: 1,
    });
    expect(r.code).toBe("ACTIVE_STAY_IN_OTHER_PROPERTY");
    expect(r.error).toContain("Tal Avenue");
    expect(r.error).toContain("غرفة 203 سرير 1");
    expect(r.error).toContain("اعمله خروج");
    expect(r.errorEn).toContain("room 203, bed 1");
  });
});
