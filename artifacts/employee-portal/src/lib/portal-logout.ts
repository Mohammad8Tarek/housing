/**
 * portal-logout.ts — one logout for every Log Out button in the portal.
 *
 * Before the session is cleared, this device stops receiving the resident's
 * push notifications (browser web push and the Android app's FCM token), so
 * the next person who uses the phone or browser never sees them. Then the
 * server session is ended and the local session data is wiped.
 *
 * Every step is best effort and time-boxed: logout always completes, even
 * offline or when the server is unreachable.
 */
import { apiFetch, clearSessionCache } from "./api";
import { unregisterNativePush } from "../hooks/useNativePush";

const STEP_TIMEOUT_MS = 4000;

function withTimeout<T>(p: Promise<T>, ms = STEP_TIMEOUT_MS): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    p.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      () => {
        clearTimeout(timer);
        resolve();
      },
    );
  });
}

type PushNavigator = {
  serviceWorker?: {
    getRegistration?: () => Promise<
      | {
          pushManager?: {
            getSubscription: () => Promise<{
              endpoint: string;
              unsubscribe: () => Promise<boolean>;
            } | null>;
          };
        }
      | undefined
    >;
  };
};

/**
 * Remove this browser's web push subscription: on the server first (while the
 * session is still valid), then in the browser so the endpoint dies.
 * Returns true when a subscription was found and removed.
 */
export async function removeWebPushSubscription(
  nav: PushNavigator | undefined = typeof navigator !== "undefined"
    ? (navigator as unknown as PushNavigator)
    : undefined,
): Promise<boolean> {
  // getRegistration (not .ready): .ready never settles without a worker.
  const reg = await nav?.serviceWorker?.getRegistration?.();
  const sub = await reg?.pushManager?.getSubscription();
  if (!sub) return false;
  try {
    await apiFetch("/api/push/unsubscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
  } finally {
    // Even if the server call failed, the browser endpoint is revoked, so
    // the push service rejects later sends and the server drops the row.
    await sub.unsubscribe().catch(() => false);
  }
  return true;
}

/** Log the resident out of the portal on this device. */
export async function logoutPortal(): Promise<void> {
  await Promise.all([
    withTimeout(removeWebPushSubscription()),
    withTimeout(unregisterNativePush()),
  ]);
  await withTimeout(apiFetch("/api/portal-auth/logout", { method: "POST" }));
  clearSessionCache();
}
