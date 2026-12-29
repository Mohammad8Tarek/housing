import { describe, expect, it } from "vitest";
import { guestHostingListKey, isQueryOfModule } from "../ws-query-keys";
import { holdsPost } from "../../pages/hosting-requests/hosting-request-helpers";

describe("live updates reach the hosting pages", () => {
  it("Guest Hosting reloads when a hosting is created or changed", () => {
    expect(
      isQueryOfModule(guestHostingListKey(1, 1, 10), "accommodation"),
    ).toBe(true);
  });

  it("request lists, counts and history reload together", () => {
    for (const key of [
      ["/api/hosting-requests", 1, { page: 1 }],
      ["/api/hosting-requests/counts", 1],
      ["/api/hosting-requests", "T-2026-0001"],
      ["hosting-history", "100", 1],
    ])
      expect(isQueryOfModule(key, "hosting-requests")).toBe(true);
  });

  it("leaves other queries alone", () => {
    expect(isQueryOfModule(["/api/hostings-x"], "accommodation")).toBe(false);
    expect(isQueryOfModule(["/api/profiles"], "hosting-requests")).toBe(false);
    expect(isQueryOfModule([{ a: 1 }], "accommodation")).toBe(false);
    expect(isQueryOfModule(["/api/rooms"], "unknown")).toBe(false);
  });
});

describe("who sees the approve button", () => {
  it("goes by approval post, from the job title or a role", () => {
    expect(holdsPost({ jobTitle: "HR Manager", roles: [] }, "hr_manager")).toBe(
      true,
    );
    expect(
      holdsPost(
        { jobTitle: null, roles: ["staff", "hr_manager"] },
        "hr_manager",
      ),
    ).toBe(true);
  });

  it("not for a super admin without the post, whom the server refuses", () => {
    expect(
      holdsPost({ jobTitle: null, roles: ["super_admin"] }, "hr_manager"),
    ).toBe(false);
    expect(holdsPost(null, "hr_manager")).toBe(false);
    expect(holdsPost({ roles: [] }, undefined)).toBe(false);
  });
});
