import { describe, expect, it } from "vitest";
import { bodyLimitTier } from "../body-limits";

const req = (path: string, session: Record<string, unknown> = {}) =>
  ({ path, session }) as any;

describe("request body size tiers", () => {
  it("signed-in admins and residents keep the large limit", () => {
    expect(bodyLimitTier(req("/api/documents", { userId: 3 }))).toBe(
      "signedIn",
    );
    expect(
      bodyLimitTier(req("/api/portal-data/x", { portal: { profileId: 1 } })),
    ).toBe("signedIn");
  });
  it("public photo, HR sync and gate routes get the medium limit", () => {
    expect(bodyLimitTier(req("/api/public/room-request"))).toBe("machine");
    expect(bodyLimitTier(req("/api/hr-sync/receive"))).toBe("machine");
    expect(bodyLimitTier(req("/api/gate/device/event"))).toBe("machine");
    expect(bodyLimitTier(req("/api/hr-link/bridge/result"))).toBe("machine");
  });
  it("anything else without a session gets the small limit", () => {
    expect(bodyLimitTier(req("/api/auth/login"))).toBe("anonymous");
    expect(bodyLimitTier(req("/api/portal-auth/login"))).toBe("anonymous");
    expect(bodyLimitTier(req("/api/publicity"))).toBe("anonymous");
    expect(bodyLimitTier({ path: "/api/x" } as any)).toBe("anonymous");
  });
});
