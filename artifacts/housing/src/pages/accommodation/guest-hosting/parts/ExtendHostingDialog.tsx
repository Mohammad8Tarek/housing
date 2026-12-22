// Extend a hosting: a later end date and the reason. Saved at once, with no
// approval step; the server checks that the room is free in the extra nights.
import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { DateInput } from "@/components/ui/date-input";
import { Textarea } from "@/components/ui/textarea";
import { formatDate, isoToDate, toISODate } from "@/lib/date-utils";
import { cairoToday } from "@/lib/field-rules";
import type { GuestHostingState } from "./useGuestHostingState";

const PRESET_NIGHTS = [1, 2, 3, 7];

function addDays(iso: string, days: number): string {
  const d = isoToDate(iso);
  if (!d) return "";
  d.setDate(d.getDate() + days);
  return toISODate(d);
}

function ExtendForm({ hosting, s }: { hosting: any; s: GuestHostingState }) {
  const {
    ar,
    can,
    numericPropertyId,
    getHostName,
    getRoomNumber,
    setExtendHosting,
    invalidate,
    setSelectedHostingKey,
    setKeyPromptRoomId,
    setKeyPromptOpen,
  } = s;
  const start = String(hosting.expectedFrom ?? "").slice(0, 10);
  const currentEnd = String(hosting.expectedTo ?? "").slice(0, 10);
  const today = cairoToday();
  // A hosting already past its end date is extended from today.
  const base = currentEnd > today ? currentEnd : today;

  const [newEnd, setNewEnd] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when the stay passes the hotel's max nights: saving again confirms it.
  const [overLimit, setOverLimit] = useState(false);

  const startDate = isoToDate(start);
  const endDate = isoToDate(newEnd);
  const nights =
    startDate && endDate
      ? Math.round((endDate.getTime() - startDate.getTime()) / 86_400_000)
      : null;

  const pickEnd = (iso: string) => {
    setNewEnd(iso);
    setError(null);
    setOverLimit(false);
  };

  const issueKey = (updated: any) => {
    setSelectedHostingKey(updated);
    setKeyPromptRoomId(updated.roomId ? String(updated.roomId) : "");
    setKeyPromptOpen(true);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/hostings/${hosting.id}/extend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          propertyId: hosting.propertyId ?? numericPropertyId,
          expectedTo: newEnd,
          reason: reason.trim(),
          overMaxNights: overLimit,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setOverLimit(data.code === "OVER_MAX_NIGHTS");
        setError(
          (ar ? data.messageAr : data.messageEn) ||
            data.error ||
            (ar ? "التمديد منفعش" : "Could not extend the hosting"),
        );
        return;
      }
      invalidate();
      setExtendHosting(null);
      const done = ar
        ? `تم تمديد الاستضافة حتى ${formatDate(newEnd)}`
        : `Hosting extended to ${formatDate(newEnd)}`;
      // Cards are encoded with the end date they were issued for.
      if (hosting.status === "ACTIVE" && can("smart_locks", "create")) {
        toast.success(done, {
          description: ar
            ? "كروت الغرفة القديمة بتقف على التاريخ القديم"
            : "Room cards issued earlier stop on the old date",
          duration: 12_000,
          action: {
            label: ar ? "إصدار مفتاح" : "Issue key",
            onClick: () => issueKey(data),
          },
        });
      } else {
        toast.success(done);
      }
    } catch {
      setError(
        ar
          ? "مفيش اتصال بالسيرفر. جرّب تاني"
          : "Could not reach the server. Try again",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
        <div className="min-w-0">
          <span className="block text-xs text-muted-foreground">
            {ar ? "الموظف المستضيف" : "Host"}
          </span>
          <span className="block truncate font-semibold">
            {getHostName(hosting)}
          </span>
        </div>
        <div>
          <span className="block text-xs text-muted-foreground">
            {ar ? "الغرفة" : "Room"}
          </span>
          <span className="font-semibold">{getRoomNumber(hosting)}</span>
        </div>
        <div>
          <span className="block text-xs text-muted-foreground">
            {ar ? "من" : "From"}
          </span>
          <span className="font-semibold">{formatDate(start)}</span>
        </div>
        <div>
          <span className="block text-xs text-muted-foreground">
            {ar ? "تاريخ النهاية الحالي" : "Current end date"}
          </span>
          <span className="font-semibold">{formatDate(currentEnd)}</span>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label>{ar ? "تاريخ النهاية الجديد" : "New end date"} *</Label>
        <DateInput
          value={newEnd}
          min={currentEnd >= today ? addDays(currentEnd, 1) : today}
          onChange={pickEnd}
        />
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {PRESET_NIGHTS.map((n) => (
            <Button
              key={n}
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs font-normal"
              onClick={() => pickEnd(addDays(base, n))}
            >
              {ar
                ? n === 1
                  ? "ليلة"
                  : n === 2
                    ? "ليلتين"
                    : n === 7
                      ? "أسبوع"
                      : `${n} ليالي`
                : n === 1
                  ? "1 night"
                  : n === 7
                    ? "1 week"
                    : `${n} nights`}
            </Button>
          ))}
          {nights !== null && nights > 0 && (
            <span className="text-xs text-muted-foreground">
              {ar
                ? `إجمالي الإقامة: ${nights} ليلة`
                : `Whole stay: ${nights} nights`}
            </span>
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        <Label>{ar ? "سبب التمديد" : "Reason"} *</Label>
        <Textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={2}
          maxLength={500}
        />
      </div>

      {error && (
        <div
          role="alert"
          className={`flex gap-2 rounded-lg border p-3 text-sm ${
            overLimit
              ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
              : "border-destructive/40 bg-destructive/10 text-destructive"
          }`}
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <Button variant="outline" onClick={() => setExtendHosting(null)}>
          {ar ? "إلغاء" : "Cancel"}
        </Button>
        <Button
          onClick={save}
          disabled={saving || !newEnd || !reason.trim()}
          className="gap-1.5"
        >
          <CalendarPlus className="h-4 w-4" />
          {saving
            ? ar
              ? "جاري التمديد..."
              : "Extending..."
            : overLimit
              ? ar
                ? "تمديد رغم الحد"
                : "Extend past the limit"
              : ar
                ? "تمديد"
                : "Extend"}
        </Button>
      </div>
    </div>
  );
}

export function renderExtendHostingDialog(s: GuestHostingState) {
  const { ar, extendHosting, setExtendHosting } = s;
  return (
    <Dialog
      open={!!extendHosting}
      onOpenChange={(open) => {
        if (!open) setExtendHosting(null);
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{ar ? "تمديد الاستضافة" : "Extend Hosting"}</DialogTitle>
        </DialogHeader>
        {extendHosting && (
          <ExtendForm key={extendHosting.id} hosting={extendHosting} s={s} />
        )}
      </DialogContent>
    </Dialog>
  );
}
