import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/queue", () => ({ exportQueue: null }));

const { canAccessJob } = await import("../jobs");

describe("export job access", () => {
  it("lets the owner and system admins see a job", () => {
    expect(canAccessJob({ session: { userId: 7 } }, { userId: 7 })).toBe(true);
    expect(canAccessJob({ session: { userId: "7" } }, { userId: 7 })).toBe(
      true,
    );
    expect(
      canAccessJob(
        { session: { userId: 1 }, authUser: { isSystemAdmin: true } },
        {
          userId: 7,
        },
      ),
    ).toBe(true);
  });
  it("refuses other users, and everyone but admins for ownerless jobs", () => {
    expect(canAccessJob({ session: { userId: 8 } }, { userId: 7 })).toBe(false);
    expect(canAccessJob({ session: { userId: 8 } }, {})).toBe(false);
    expect(canAccessJob({ session: { userId: 8 } }, undefined)).toBe(false);
    expect(canAccessJob({ session: {} }, { userId: undefined })).toBe(false);
  });
});
