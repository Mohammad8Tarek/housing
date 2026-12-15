import { describe, expect, it } from "vitest";
import {
  isPasswordExpired,
  isPasswordRulesExempt,
} from "../password-policy.js";

describe("isPasswordRulesExempt", () => {
  it.each([
    [["super_admin"], true],
    [["SUPER_ADMIN"], true],
    [[" system_admin "], true],
    [["admin", "super_admin"], true],
    [["admin"], false],
    [["manager"], false],
    [[], false],
    [null, false],
    ["super_admin", false],
  ])("%j -> %s", (roles, expected) => {
    expect(isPasswordRulesExempt(roles)).toBe(expected);
  });

  it("does not change the expiry check itself for other users", async () => {
    const old = { passwordChangedAt: new Date(Date.now() - 200 * 86_400_000) };
    expect(await isPasswordExpired(old, { expiryDays: 90 } as any)).toBe(true);
  });
});
