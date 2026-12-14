// Shown with the "Past check-out date" filter: reservations still marked
// "Checked In" whose check-out date has passed but that hold no bed (no
// In-House stay). They are not stays, so they are not table rows, but they
// must not be hidden: someone has to check the guest out or re-house them.
import { useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, LogOut } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { formatDate } from "@/lib/date-utils";
import { usePermission } from "@/hooks/use-permission";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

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
  const { can } = usePermission();
  const queryClient = useQueryClient();
  const [closing, setClosing] = useState<StaleReservation | null>(null);
  const [busy, setBusy] = useState(false);
  const canClose =
    can("reservations", "checkout") || can("reservations", "edit");

  if (!items || items.length === 0) return null;

  // Closes the reservation through the same checkout as the Reservations
  // screen (PATCH /reservations/:id/checkout). The stay is already gone, so the
  // server only marks the reservation COMPLETED; the room is not touched. The
  // check-out date sent is the reservation's own planned date, the day the
  // guest left, not today.
  const confirmClose = async () => {
    if (!closing) return;
    setBusy(true);
    try {
      await customFetch(`/api/reservations/${closing.id}/checkout`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(closing.checkOutDate
            ? { checkOutDate: closing.checkOutDate }
            : {}),
          reason: "Guest left, reservation closed from In-House review",
        }),
      });
      toast.success(ar ? "تم إغلاق الحجز" : "Reservation closed");
      setClosing(null);
      queryClient.invalidateQueries({ queryKey: ["/api/assignments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/reservations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/dashboard"] });
    } catch (e: any) {
      toast.error(
        e?.data?.error ||
          e?.message ||
          (ar ? "تعذر إغلاق الحجز" : "Could not close the reservation"),
      );
    } finally {
      setBusy(false);
    }
  };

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
                {canClose && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 shrink-0 px-2 text-[11px]"
                    onClick={() => setClosing(r)}
                  >
                    <LogOut className="w-3 h-3 me-1" />
                    {ar ? "غادر" : "Left"}
                  </Button>
                )}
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

      <AlertDialog
        open={!!closing}
        onOpenChange={(open) => {
          if (!open && !busy) setClosing(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {ar
                ? "إغلاق الحجز لأن النزيل غادر؟"
                : "Close the reservation: guest left?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {closing &&
                (ar
                  ? `حجز ${`${closing.firstName} ${closing.lastName}`.trim() || `#${closing.id}`} (غرفة ${closing.roomNumber || "—"}) سيصبح "منتهي" بتاريخ خروج ${formatDate(closing.checkOutDate, "—")}. الغرفة والسرير لن يتغيرا لأنهما فارغان بالفعل.`
                  : `${`${closing.firstName} ${closing.lastName}`.trim() || `#${closing.id}`}'s reservation (room ${closing.roomNumber || "—"}) becomes Completed with check-out ${formatDate(closing.checkOutDate, "—")}. The room and bed are not changed, they are already free.`)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              {ar ? "إلغاء" : "Cancel"}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void confirmClose();
              }}
            >
              {ar ? "إغلاق الحجز" : "Close reservation"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
