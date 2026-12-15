/**
 * loadAuthUser refuses sessions whose password has expired (until it is
 * changed) and accounts in a blocked status. No database: the user row comes
 * from a fake db.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state: { row: Record<string, unknown> | null } = { row: null };

vi.mock("@workspace/db", () => ({
  usersTable: { id: "id" },
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => (state.row ? [state.row] : []) }),
      }),
    }),
  },
}));
vi.mock("@workspace/queue", () => ({ getRedisConnection: () => null }));

const { loadAuthUser, isBlockedUserStatus, invalidateAuthUserCache } =
  await import("../permissions");

function fakeRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => {
    res.statusCode = c;
    return res;
  };
  res.json = (b: unknown) => {
    res.body = b;
    return res;
  };
  return res;
}
const fakeReq = (session: Record<string, unknown>) =>
  ({
    session: { ...session, destroy: (cb: () => void) => cb() },
    query: {},
    params: {},
    body: {},
    headers: {},
  }) as any;

describe("loadAuthUser gates", () => {
  beforeEach(() => {
    invalidateAuthUserCache();
    state.row = {
      id: 5,
      username: "u",
      status: "active",
      roles: ["admin"],
      permissions: [],
      propertyId: 1,
      propertyIds: [1],
    };
  });

  it("lets an active user with a valid password through", async () => {
    const res = fakeRes();
    const user = await loadAuthUser(fakeReq({ userId: 5 }), res);
    expect(user?.id).toBe(5);
  });

  it("answers 403 PASSWORD_EXPIRED while the password is expired", async () => {
    const res = fakeRes();
    const user = await loadAuthUser(
      fakeReq({ userId: 5, passwordExpired: true }),
      res,
    );
    expect(user).toBeNull();
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe("PASSWORD_EXPIRED");
  });

  it("lets a super admin through even if the session says expired", async () => {
    state.row = { ...state.row, roles: ["super_admin"] };
    const res = fakeRes();
    const req = fakeReq({
      userId: 5,
      passwordExpired: true,
      isSystemAdmin: true,
    });
    const user = await loadAuthUser(req, res);
    expect(user?.id).toBe(5);
    expect(req.session.passwordExpired).toBe(false);
  });

  it.each(["disabled", "DISABLED", "suspended", "inactive", "locked"])(
    "refuses a %s account",
    async (status) => {
      state.row = { ...state.row, status };
      const res = fakeRes();
      const user = await loadAuthUser(fakeReq({ userId: 5 }), res);
      expect(user).toBeNull();
      expect(res.statusCode).toBe(403);
    },
  );

  it("knows which statuses are blocked", () => {
    expect(isBlockedUserStatus(" Disabled ")).toBe(true);
    expect(isBlockedUserStatus("active")).toBe(false);
    expect(isBlockedUserStatus(null)).toBe(false);
  });
});
