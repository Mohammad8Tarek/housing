import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { SkeletonList } from "./SkeletonLoader";
import { useTheme } from "../lib/theme";
import { apiFetch } from "../lib/api";
import { useQueryClient } from "@tanstack/react-query";
import {
  useNotifications,
  portalKeys,
  type NotificationsPayload,
  type PortalNotification,
} from "../lib/portal-queries";
import MaterialIcon from "./MaterialIcon";

// A dedicated, read-only board of management announcements for residents.
// Reuses the existing notifications feed (type === "announcement") so there is
// no new backend surface — announcements are created by admins via the
// portal-notifications API and already arrive here through the same query and
// the same WebSocket invalidation (MODULE_TO_KEYS.notifications).
const HIGH_PRIORITIES = new Set(["high", "urgent", "critical", "important"]);

function isHigh(p?: string | null): boolean {
  return !!p && HIGH_PRIORITIES.has(String(p).toLowerCase());
}

function formatWhen(createdAt: string, isRtl: boolean): string {
  try {
    const d = new Date(createdAt);
    const now = new Date();
    const diff = Math.floor((now.getTime() - d.getTime()) / 1000);
    if (diff < 60) return isRtl ? "الآن" : "Just now";
    if (diff < 3600)
      return isRtl
        ? `منذ ${Math.floor(diff / 60)} د`
        : `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400)
      return isRtl
        ? `منذ ${Math.floor(diff / 3600)} س`
        : `${Math.floor(diff / 3600)}h ago`;
    // DD/MM/YYYY per the Egyptian/hospitality date standard.
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    return `${dd}/${mm}/${d.getFullYear()}`;
  } catch {
    return "";
  }
}

export default function TabAnnouncements() {
  const { lang } = useTheme();
  const isRtl = lang === "ar";
  const queryClient = useQueryClient();

  const notificationsQuery = useNotifications();
  const isLoading = notificationsQuery.isLoading && !notificationsQuery.data;

  const announcements = useMemo(() => {
    const all = (notificationsQuery.data?.notifications ??
      []) as PortalNotification[];
    return all
      .filter((n) => (n.type || "") === "announcement")
      .sort((a, b) => {
        // Important first, then newest first.
        const ai = isHigh(a.priority) ? 1 : 0;
        const bi = isHigh(b.priority) ? 1 : 0;
        if (ai !== bi) return bi - ai;
        return (
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      });
  }, [notificationsQuery.data]);

  const unread = announcements.filter((n) => !n.isRead).length;
  const [markingAll, setMarkingAll] = useState(false);

  const patchCache = (
    fn: (prev: NotificationsPayload) => NotificationsPayload,
  ) =>
    queryClient.setQueryData<NotificationsPayload>(
      portalKeys.notifications,
      (prev) => fn(prev ?? { notifications: [], unreadCount: 0 }),
    );

  const markAsRead = async (id: number) => {
    patchCache((prev) => ({
      notifications: prev.notifications.map((n) =>
        n.id === id ? { ...n, isRead: true } : n,
      ),
      unreadCount: Math.max(0, prev.unreadCount - 1),
    }));
    try {
      await apiFetch(`/api/portal-notifications/read/${id}`, {
        method: "PUT",
        credentials: "include",
      });
      window.dispatchEvent(new Event("refresh_notifications"));
    } catch {
      /* silent — cache already updated optimistically */
    }
  };

  const markAllRead = async () => {
    const ids = announcements.filter((n) => !n.isRead).map((n) => n.id);
    if (!ids.length) return;
    setMarkingAll(true);
    patchCache((prev) => ({
      notifications: prev.notifications.map((n) =>
        ids.includes(n.id) ? { ...n, isRead: true } : n,
      ),
      unreadCount: Math.max(0, prev.unreadCount - ids.length),
    }));
    try {
      for (const id of ids) {
        await apiFetch(`/api/portal-notifications/read/${id}`, {
          method: "PUT",
          credentials: "include",
        });
      }
      window.dispatchEvent(new Event("refresh_notifications"));
    } catch {
      /* silent */
    } finally {
      setMarkingAll(false);
    }
  };

  if (isLoading) return <SkeletonList items={4} />;

  return (
    <div className="px-4 pt-4 pb-4 space-y-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2
            className="text-xl font-bold text-foreground"
            style={{ fontFamily: "'Playfair Display', serif" }}
          >
            {isRtl ? "إعلانات الإدارة" : "Announcements"}
          </h2>
          <p className="text-[11px] text-muted2 mt-0.5">
            {isRtl
              ? "التعميمات والإعلانات الرسمية من إدارة السكن"
              : "Official notices and bulletins from housing management."}
          </p>
        </div>
        {unread > 0 && (
          <button
            onClick={markAllRead}
            disabled={markingAll}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent2/10 text-accent2 text-[11px] font-bold hover:bg-accent2/20 transition-all disabled:opacity-50 shrink-0"
          >
            {markingAll ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <MaterialIcon icon="done_all" size={16} />
            )}
            {isRtl ? "تحديد الكل كمقروء" : "Mark all read"}
          </button>
        )}
      </div>

      {announcements.length > 0 ? (
        <div className="space-y-2.5">
          {announcements.map((n) => {
            const high = isHigh(n.priority);
            const title = isRtl ? n.titleAr || n.title : n.title;
            const message = isRtl ? n.messageAr || n.message : n.message;
            return (
              <article
                key={n.id}
                onClick={() => {
                  if (!n.isRead) markAsRead(n.id);
                }}
                className={`relative rounded-2xl p-4 transition-all cursor-pointer hover:shadow-sm border ${
                  !n.isRead
                    ? "bg-card border-accent2/25 shadow-sm"
                    : "bg-card border-border2"
                }`}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      high
                        ? "bg-amber-500/10 text-amber-500"
                        : n.isRead
                          ? "bg-surface text-muted2"
                          : "bg-accent2/10 text-accent2"
                    }`}
                  >
                    <MaterialIcon icon="campaign" size={20} fill={!n.isRead} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <h3
                        className={`text-[14px] font-bold leading-snug ${
                          n.isRead ? "text-muted2" : "text-foreground"
                        }`}
                      >
                        {title}
                      </h3>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {!n.isRead && (
                          <span className="w-1.5 h-1.5 rounded-full bg-accent2" />
                        )}
                        <span className="text-[9px] text-muted2 whitespace-nowrap">
                          {formatWhen(n.createdAt, isRtl)}
                        </span>
                      </div>
                    </div>
                    {high && (
                      <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 text-[9px] font-bold">
                        <MaterialIcon icon="priority_high" size={11} />
                        {isRtl ? "هام" : "Important"}
                      </span>
                    )}
                    <p className="text-[12px] text-muted2 mt-1.5 leading-relaxed whitespace-pre-line">
                      {message}
                    </p>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <div className="w-14 h-14 rounded-2xl bg-accent2/10 flex items-center justify-center mb-3">
            <MaterialIcon
              icon="campaign"
              size={28}
              className="text-accent2/50"
            />
          </div>
          <p className="text-foreground font-semibold text-sm mb-1">
            {isRtl ? "لا توجد إعلانات" : "No announcements"}
          </p>
          <p className="text-muted2 text-[12px]">
            {isRtl
              ? "ستظهر إعلانات الإدارة هنا عند نشرها"
              : "Management announcements will appear here when posted."}
          </p>
        </div>
      )}
    </div>
  );
}
