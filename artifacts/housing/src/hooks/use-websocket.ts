/**
 * housing/src/hooks/use-websocket.ts
 *
 * Features:
 * 1. Handles both "SYNC_DATA" (invalidate all) and "data_updated" (module-specific)
 * 2. Exponential backoff reconnect (3s → 6s → 12s → max 30s), then a full
 *    refresh to catch up on what was missed
 * 3. Returns isConnected status
 * 4. One connection per component lifecycle — no leaks
 * 5. Real-time Toast Notifications
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/context/AuthContext";
import { useProperty } from "@/context/PropertyContext";
import { toast } from "sonner";
import { useLanguage } from "@/context/LanguageContext";
import { createWebSocketUrl, resolveApiUrl } from "@/lib/api-origin";
import { isQueryOfModule } from "@/lib/ws-query-keys";

/** Longest wait between two attempts to reconnect. */
const MAX_RETRY_MS = 30_000;

export function useWebSocket(): { isConnected: boolean } {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { activePropertyId } = useProperty();
  const { language } = useLanguage();
  const ar = language === "ar";

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptsRef = useRef(0);
  // Bumped when the hotel or user changes (and on unmount): work started for an
  // earlier connection sees its number is old and stops.
  const generationRef = useRef(0);
  const connectedBeforeRef = useRef(false);
  const [isConnected, setIsConnected] = useState(false);

  // Use refs to avoid reconnecting WS when language/toast change
  const toastRef = useRef(toast);
  const arRef = useRef(ar);

  useEffect(() => {
    toastRef.current = toast;
    arRef.current = ar;
  }, [toast, ar]);

  const invalidateModule = useCallback(
    (module: string) => {
      console.info(`[WS] Invalidating module: ${module}`);

      queryClient.invalidateQueries({
        predicate: (query) => isQueryOfModule(query.queryKey, module),
        refetchType: "active",
      });
    },
    [queryClient],
  );

  const invalidateAll = useCallback(() => {
    console.info("[WS] Invalidating ALL queries");
    queryClient.invalidateQueries({
      type: "active",
      refetchType: "active",
    });
  }, [queryClient]);

  const connect = useCallback(async () => {
    const generation = generationRef.current;
    const isCurrent = () => generation === generationRef.current;
    const retryLater = () => {
      attemptsRef.current++;
      const delay = Math.min(
        3_000 * 2 ** (attemptsRef.current - 1),
        MAX_RETRY_MS,
      );
      console.info(
        `[WS] Will reconnect in ${delay}ms (attempt #${attemptsRef.current})`,
      );
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
      reconnectRef.current = setTimeout(connect, delay);
    };

    const currentUserId = user?.id;
    const currentPropertyId = activePropertyId;

    if (!currentUserId || !currentPropertyId) {
      console.info("[WS] Skipping connect — user or propertyId not ready:", {
        userId: currentUserId,
        propertyId: currentPropertyId,
      });
      return;
    }

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      console.info("[WS] Already connected, skipping");
      return;
    }

    const wsParams = new URLSearchParams({
      propertyId: String(currentPropertyId),
    });

    // Without a token the server refuses the socket. A failed request (the
    // server restarting after an update, say) is tried again; giving up here
    // left the page with no live updates until it was reloaded.
    let token: string | undefined;
    try {
      const tokenRes = await fetch(
        resolveApiUrl(`/api/auth/ws-token?propertyId=${currentPropertyId}`),
        { credentials: "include" },
      );
      if (tokenRes.ok) {
        token = (await tokenRes.json())?.token;
      } else {
        console.warn("[WS] Failed to issue auth token:", tokenRes.status);
      }
    } catch (err) {
      console.warn("[WS] Failed to fetch auth token:", err);
    }

    if (!isCurrent()) return;
    if (!token) {
      retryLater();
      return;
    }
    wsParams.set("token", token);

    const wsUrl = createWebSocketUrl("/ws", wsParams);

    console.info("[WS] Attempting connection:", wsUrl.replace(/\?.*/, "?***"));

    try {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = ({ data }) => {
        try {
          const msg = JSON.parse(data as string);
          console.info(
            "[WS] Message received:",
            msg.type,
            "| module:",
            msg.module,
            "| action:",
            msg.action,
          );

          if (msg.type === "connected") {
            // Sent once the server has accepted the sign-in; a refused socket
            // opens too, then closes.
            setIsConnected(true);
            attemptsRef.current = 0;
            // Catch up on what was sent while the connection was down.
            if (connectedBeforeRef.current) invalidateAll();
            connectedBeforeRef.current = true;
          } else if (msg.type === "SYNC_DATA") {
            console.info("[WS] SYNC_DATA — invalidating all queries");
            invalidateAll();
          } else if (msg.type === "notification" && msg.data) {
            const targetUserId = Number(msg.data.targetUserId);
            const isForCurrentUser = !targetUserId || targetUserId === user?.id;

            if (!isForCurrentUser) {
              console.info("[WS] Notification filtered out for another user", {
                targetUserId,
                currentUserId: user?.id,
              });
              return;
            }

            console.info("[WS] New Custom Notification Received");
            toastRef.current(
              arRef.current
                ? msg.data.titleAr || msg.data.title
                : msg.data.title,
              {
                description: arRef.current
                  ? msg.data.messageAr || msg.data.message
                  : msg.data.message,
              },
            );
            invalidateModule("notifications");
          } else if (msg.module || msg.type === "data_updated") {
            const targetMod = msg.module || "all";
            console.info(`[WS] ${targetMod}/${msg.action} — invalidating`);
            if (msg.module) {
              invalidateModule(msg.module as string);
            } else {
              invalidateAll();
            }

            // NOTE: no success toasts here on purpose. The broadcast reaches
            // EVERY connected client in the property, so a "done successfully"
            // toast would pop up on other users' screens for actions they did
            // not perform. Feedback belongs to the local mutation that the
            // acting user triggered. Background refresh only.
          }
        } catch (e) {
          console.error("[WS] ❌ Failed to parse message:", e);
        }
      };

      ws.onclose = (ev) => {
        console.info(`[WS] Connection closed (code: ${ev.code})`);
        // Closed because the page moved to another hotel: the new connection
        // is not this one's business.
        if (!isCurrent()) return;
        setIsConnected(false);
        wsRef.current = null;
        retryLater();
      };

      ws.onerror = (err) => {
        console.error("[WS] ❌ WebSocket error:", err);
      };

      const pingId = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25_000);

      ws.addEventListener("close", () => clearInterval(pingId));
    } catch (err) {
      console.error("[WS] ❌ Failed to create WebSocket:", err);
      retryLater();
    }
  }, [user?.id, activePropertyId, invalidateModule, invalidateAll]);

  useEffect(() => {
    attemptsRef.current = 0;
    connectedBeforeRef.current = false;
    connect();

    return () => {
      generationRef.current++;
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
      wsRef.current?.close(1000, "Component unmounted");
      wsRef.current = null;
      setIsConnected(false);
    };
  }, [connect]);

  return { isConnected };
}
