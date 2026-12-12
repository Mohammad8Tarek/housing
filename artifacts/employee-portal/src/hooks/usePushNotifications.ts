import { useState, useEffect, useCallback } from "react";
import { apiFetch } from "../lib/api";

function urlBase64ToUint8Array(base64String: string): ArrayBuffer {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray.buffer;
}

function subscriptionBody(sub: PushSubscription): string {
  const subJson = sub.toJSON() as { keys?: { p256dh?: string; auth?: string } };
  return JSON.stringify({
    endpoint: sub.endpoint,
    p256dhKey: subJson.keys?.p256dh || "",
    authKey: subJson.keys?.auth || "",
  });
}

/**
 * After a login, point this browser's existing push subscription (if the
 * resident turned notifications on here before) at the resident who is signed
 * in now, so a shared browser never keeps receiving the previous resident's
 * notifications. Does nothing when this browser has no subscription: turning
 * notifications on stays the resident's own choice.
 */
export async function claimWebPushSubscription(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator))
    return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    if (!sub) return;
    await apiFetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: subscriptionBody(sub),
    });
  } catch {
    /* best effort */
  }
}

export function usePushNotifications() {
  const [permission, setPermission] =
    useState<NotificationPermission>("default");
  const [subscription, setSubscription] = useState<PushSubscription | null>(
    null,
  );
  const [isSupported, setIsSupported] = useState(false);

  useEffect(() => {
    setIsSupported("serviceWorker" in navigator && "PushManager" in window);
    if ("Notification" in window) {
      setPermission(Notification.permission);
    }
    navigator.serviceWorker?.ready?.then((reg) => {
      reg.pushManager.getSubscription().then((sub) => {
        setSubscription(sub);
      });
    });
  }, []);

  const requestPermission =
    useCallback(async (): Promise<NotificationPermission> => {
      if (!("Notification" in window)) return "denied";
      const result = await Notification.requestPermission();
      setPermission(result);
      return result;
    }, []);

  const subscribe = useCallback(async (): Promise<boolean> => {
    if (!isSupported) return false;

    try {
      const perm = await requestPermission();
      if (perm !== "granted") return false;

      const keyRes = await apiFetch("/api/push/vapid-key", {
        credentials: "include",
      });
      const keyData = await keyRes.json();
      if (!keyData.success || !keyData.publicKey) return false;

      const registration = await navigator.serviceWorker.ready;

      const sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
      });

      const res = await apiFetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: subscriptionBody(sub),
      });

      if (res.ok) {
        setSubscription(sub);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [isSupported, requestPermission]);

  const unsubscribe = useCallback(async (): Promise<boolean> => {
    if (!subscription) return false;
    try {
      await subscription.unsubscribe();
      await apiFetch("/api/push/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      setSubscription(null);
      return true;
    } catch {
      return false;
    }
  }, [subscription]);

  return {
    isSupported,
    permission,
    isSubscribed: !!subscription,
    requestPermission,
    subscribe,
    unsubscribe,
  };
}
