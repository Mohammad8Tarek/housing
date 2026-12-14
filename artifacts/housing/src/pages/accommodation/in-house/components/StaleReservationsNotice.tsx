// Shown with the "Past check-out date" filter: reservations still marked
// "Checked In" whose check-out date has passed but that hold no bed (no
// In-House stay). They are not stays, so they are not table rows, but they
// must not be hidden: someone has to check the guest out or re-house them.
import { Link } from "wouter";
import { AlertTriangle } from "lucide-react";
import { formatDate } from "@/lib/date-utils";

export type StaleReservation = {
  id: number;
  firstName: string;
  lastName: string;
  profileCode: string | null;
  roomId: number | null;
  roomNumber: string | null;
  checkInDate: string | null;
  checkOutDate: string | null;
};

export function StaleReservationsNotice({
  ar,
  items,
}: {
  ar: boolean;
  items?: StaleReservation[] | null;
}) {
  if (!items || items.length === 0) return null;
  return (
    <div
      role="alert"
      className="rounded-lg border border-rose-500/40 bg-rose-500/5 p-3 text-sm"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-rose-600" />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="font-semibold text-rose-700 dark:text-rose-400">
            {ar
              ? `${items.length} حجز ما زال "تم التسكين" بعد تاريخ الخروج، بدون سرير في المقيمين`
              : `${items.length} reservation(s) still "Checked In" past check-out, with no bed in In-House`}
          </p>
          <p className="text-xs text-muted-foreground">
            {ar
              ? "الحجز يقول إن النزيل بالسكن، لكن لا توجد إقامة نشطة له والغرفة تظهر شاغرة. راجع الحجز: سجّل المغادرة إن كان قد غادر، أو أعد تسكينه إن كان ما زال مقيماً."
              : "The reservation says the guest is in the building, but no active stay exists and the room shows vacant. Review it: check the guest out if they left, or re-house them if they still live here."}
          </p>
          <ul className="grid gap-1 sm:grid-cols-2">
            {items.map((r) => (
              <li
                key={r.id}
                className="flex min-w-0 items-center gap-2 rounded border border-border bg-background/60 px-2 py-1 text-xs"
              >
                <span className="truncate font-medium">
                  {`${r.firstName} ${r.lastName}`.trim() || `#${r.id}`}
                </span>
                <span className="shrink-0 rounded bg-muted px-1.5 tabular-nums">
                  {ar ? "غرفة" : "Room"} {r.roomNumber || "—"}
                </span>
                <span className="ms-auto shrink-0 tabular-nums text-rose-700 dark:text-rose-400">
                  {formatDate(r.checkInDate, "—")} →{" "}
                  {formatDate(r.checkOutDate, "—")}
                </span>
              </li>
            ))}
          </ul>
          <Link
            href="/accommodation/reservations"
            className="inline-block text-xs font-semibold text-primary underline-offset-2 hover:underline"
          >
            {ar ? "فتح الحجوزات" : "Open Reservations"}
          </Link>
        </div>
      </div>
    </div>
  );
}
