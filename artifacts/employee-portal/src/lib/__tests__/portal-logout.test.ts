import { beforeEach, describe, expect, it, vi } from "vitest";

const order: string[] = [];
const apiCalls: Array<{ path: string; body?: unknown }> = [];

vi.mock("../api", () => ({
  apiFetch: async (path: string, init?: { body?: string }) => {
    order.push(`api ${path}`);
    apiCalls.push({
      path,
      body: init?.body ? JSON.parse(init.body) : undefined,
    });
    return new Response("{}", { status: 200 });
  },
  clearSessionCache: () => {
    order.push("clear session");
  },
}));
vi.mock("../../hooks/useNativePush", () => ({
  unregisterNativePush: async () => {
    order.push("native unregister");
  },
}));

const { removeWebPushSubscription, logoutPortal } =
  await import("../portal-logout");

function fakeNavigator(endpoint: string | null) {
  const state = { unsubscribed: false };
  const nav = {
    serviceWorker: {
      getRegistration: async () => ({
        pushManager: {
          getSubscription: async () =>
            endpoint
              ? {
                  endpoint,
                  unsubscribe: async () => {
                    order.push("browser unsubscribe");
                    state.unsubscribed = true;
                    return true;
                  },
                }
              : null,
        },
      }),
    },
  };
  return { nav, state };
}

beforeEach(() => {
  order.length = 0;
  apiCalls.length = 0;
});

describe("removeWebPushSubscription", () => {
  it("removes the subscription on the server, then in the browser", async () => {
    const { nav, state } = fakeNavigator("https://push.example.test/abc");
    await expect(removeWebPushSubscription(nav)).resolves.toBe(true);
    expect(apiCalls).toEqual([
      {
        path: "/api/push/unsubscribe",
        body: { endpoint: "https://push.example.test/abc" },
      },
    ]);
    expect(state.unsubscribed).toBe(true);
    expect(order).toEqual(["api /api/push/unsubscribe", "browser unsubscribe"]);
  });

  it("does nothing when this browser has no subscription", async () => {
    const { nav } = fakeNavigator(null);
    await expect(removeWebPushSubscription(nav)).resolves.toBe(false);
    expect(apiCalls).toEqual([]);
  });

  it("does nothing without service worker support", async () => {
    await expect(removeWebPushSubscription({})).resolves.toBe(false);
    await expect(removeWebPushSubscription(undefined)).resolves.toBe(false);
    expect(apiCalls).toEqual([]);
  });
});

describe("logoutPortal", () => {
  it("stops push on this device before ending the session", async () => {
    await logoutPortal();
    const logoutAt = order.indexOf("api /api/portal-auth/logout");
    expect(order.indexOf("native unregister")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("native unregister")).toBeLessThan(logoutAt);
    expect(order[order.length - 1]).toBe("clear session");
  });
});
