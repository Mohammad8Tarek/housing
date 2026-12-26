import { describe, expect, it } from "vitest";
import { pickPortalIdentity } from "../shared.js";

const at = (
  propertyId: number,
  status: string,
  isActive: boolean | null,
  hasStay = false,
) => ({
  propertyId,
  emp: { status },
  acc: isActive === null ? null : { isActive },
  hasStay,
});

describe("pickPortalIdentity", () => {
  it("signs a moved resident in to the new hotel, whatever the order", () => {
    const old = at(1, "TRANSFERRED", false);
    const now = at(2, "ACTIVE", true, true);
    expect(pickPortalIdentity([old, now])).toBe(now);
    expect(pickPortalIdentity([now, old])).toBe(now);
  });

  it("prefers where they live when both accounts work", () => {
    const old = at(1, "TRANSFERRED", true);
    const now = at(2, "ACTIVE", true, true);
    expect(pickPortalIdentity([old, now])).toBe(now);
    const left = at(2, "LEFT", true);
    const back = at(1, "ACTIVE", true, true);
    expect(pickPortalIdentity([left, back])).toBe(back);
  });

  it("keeps someone moved before accounts followed on the one that works", () => {
    const old = at(1, "TRANSFERRED", true);
    expect(pickPortalIdentity([at(2, "ACTIVE", null, true), old])).toBe(old);
  });

  it("returns the first profile when no account works, null for nobody", () => {
    const a = at(1, "ACTIVE", null);
    expect(pickPortalIdentity([null, a, at(2, "ACTIVE", false)])).toBe(a);
    expect(pickPortalIdentity([null, undefined])).toBeNull();
  });
});
