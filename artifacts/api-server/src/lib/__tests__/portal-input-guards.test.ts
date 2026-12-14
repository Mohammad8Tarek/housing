/**
 * Small guards behind the portal-auth fixes: the property a write acts on must
 * be the one its permission was checked on, LIKE searches escape wildcards,
 * and portal account provisioning has no built-in default password.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({
  withTenant: vi.fn(),
  profilePortalAccountsTable: {},
}));

const { getCheckedPropertyId } = await import("../request-utils");
const { escapeLikePattern, containsPattern } = await import("../sql-like");
const { configuredDefaultPortalPassword, generateTemporaryPortalPassword } =
  await import("../portal-accounts");

describe("getCheckedPropertyId", () => {
  const req = (query: object, body: object) => ({ query, body });

  it("refuses a query/body property mismatch", () => {
    expect(
      getCheckedPropertyId(req({ propertyId: "1" }, { propertyId: 2 })),
    ).toBeNull();
  });

  it("returns the property the permission check used", () => {
    expect(
      getCheckedPropertyId(req({ propertyId: "3" }, { propertyId: 3 })),
    ).toBe(3);
    expect(getCheckedPropertyId(req({}, { propertyId: 4 }))).toBe(4);
    expect(getCheckedPropertyId(req({ propertyId: "5" }, {}))).toBe(5);
    expect(
      getCheckedPropertyId(req({ propertyId: "0" }, { propertyId: 6 })),
    ).toBe(6);
    expect(getCheckedPropertyId(req({}, {}))).toBe(0);
  });
});

describe("LIKE escaping", () => {
  it("escapes %, _ and backslash", () => {
    expect(escapeLikePattern("50%_a\\b")).toBe("50\\%\\_a\\\\b");
    expect(containsPattern("2_9%")).toBe("%2\\_9\\%%");
    expect(containsPattern("Ahmed")).toBe("%Ahmed%");
  });
});

describe("portal account default password", () => {
  it("is 1234 unless DEFAULT_PROFILE_PORTAL_PASSWORD overrides it", () => {
    expect(configuredDefaultPortalPassword({} as any)).toBe("1234");
    expect(
      configuredDefaultPortalPassword({
        DEFAULT_PROFILE_PORTAL_PASSWORD: "   ",
      } as any),
    ).toBe("1234");
    expect(
      configuredDefaultPortalPassword({
        DEFAULT_PROFILE_PORTAL_PASSWORD: "from-env",
      } as any),
    ).toBe("from-env");
  });

  it("admin resets get a random temporary password", () => {
    const a = generateTemporaryPortalPassword();
    const b = generateTemporaryPortalPassword();
    expect(a).toMatch(/^[A-HJ-NP-Za-km-z2-9]{10}$/);
    expect(a).not.toBe(b);
  });
});

describe("portal account rate-limit key", () => {
  it("is the identifier alone, the same however the digits are typed", async () => {
    const { portalAccountKey } = await import("../../middlewares/rate-limit");
    const key = (body: object) =>
      portalAccountKey("portal_login", { body, ip: "1.2.3.4" } as any);
    expect(key({ profileId: " 20481 " })).toBe("portal_login:acct:20481");
    expect(key({ employeeId: "٢٠٤٨١" })).toBe("portal_login:acct:20481");
    expect(key({ profileId: "۲۰۴۸۱" })).toBe("portal_login:acct:20481");
    expect(key({ profileId: "EMP-7" })).toBe(key({ profileId: "emp-7" }));
    expect(key({})).toBe("portal_login:acct:?");
  });
});
