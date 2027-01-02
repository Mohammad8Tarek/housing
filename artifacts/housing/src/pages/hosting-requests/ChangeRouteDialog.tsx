import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Loader2, Plus, Route, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { StepTimeLimitFields } from "@/components/shared/StepTimeLimitFields";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { limitError } from "@/lib/signature-timing";
import {
  refreshHostingQueries,
  routeChoices,
  warnNoSigner,
  type RouteStep,
} from "./hosting-request-helpers";

interface Row extends RouteStep {
  key: number;
}

/**
 * Who still has to sign this one request: the step it waits on and the ones
 * after it. Steps already behind it, and the hotel's own policy, stay as they
 * are. Mount it when it opens, so it starts from the request as it is now.
 */
export function ChangeRouteDialog({
  request,
  onClose,
  ar,
}: {
  request: any;
  onClose: () => void;
  ar: boolean;
}) {
  const queryClient = useQueryClient();
  const [currentStepOrder] = useState<number>(request.currentStepOrder);
  const [rows, setRows] = useState<Row[]>(() =>
    (request.approvalSteps ?? [])
      .filter((s: any) => s.stepOrder >= request.currentStepOrder)
      .map((s: any, key: number) => ({
        key,
        roleRequired: s.roleRequired,
        labelAr: s.labelAr || s.roleRequired,
        labelEn: s.labelEn || s.roleRequired,
        timeLimitMinutes: s.timeLimitMinutes ?? null,
        autoBypass: !!s.autoBypass,
      })),
  );
  const [nextKey, setNextKey] = useState(rows.length);
  const [reason, setReason] = useState("");
  const choices = routeChoices(request.approvalSteps ?? []);

  const change = (key: number, over: Partial<Row>) =>
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...over } : r)));
  const move = (index: number, by: number) =>
    setRows((all) => {
      const next = [...all];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });
  const add = () => {
    setRows((all) => [
      ...all,
      {
        key: nextKey,
        ...choices[0],
        timeLimitMinutes: null,
        autoBypass: false,
      },
    ]);
    setNextKey((k) => k + 1);
  };

  const save = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/hosting-requests/${request.id}/route`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentStepOrder,
          steps: rows.map(({ key: _key, ...step }) => step),
          reason: reason.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message);
      return json;
    },
    onSuccess: ({ waitingWithNoSigner }) => {
      toast.success(
        ar ? "تم تغيير مسار التوقيع" : "The signing route was changed",
      );
      warnNoSigner(waitingWithNoSigner, ar);
      onClose();
    },
    onError: (err: Error) => toast.error(err.message, { duration: 10_000 }),
    onSettled: () => refreshHostingQueries(queryClient),
  });
  const invalid = rows.some((r) => limitError(r.timeLimitMinutes, ar));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Route className="w-5 h-5 text-primary" />
            {ar ? "تغيير مسار توقيع الطلب" : "Change This Request's Route"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {ar
              ? "التغيير على الطلب ده بس، ومش بيغيّر مسار الفندق ولا التوقيعات اللي تمت. ولو غيّرت مدة الخطوة الحالية بتتحسب من وقت الحفظ."
              : "Only this request changes, not the hotel's route or the signatures already made. A new time for the current step counts from when you save."}
          </DialogDescription>
        </DialogHeader>

        <ol className="space-y-3">
          {rows.map((row, index) => (
            <li key={row.key} className="rounded-lg border p-3 space-y-3">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 shrink-0 rounded-full border text-xs font-bold flex items-center justify-center">
                  {currentStepOrder + index}
                </span>
                <select
                  aria-label={ar ? "الموقّع" : "Signer"}
                  className="flex-1 min-w-0 h-9 px-2 rounded-md border text-sm bg-background focus:outline-none focus:ring-1 focus:ring-primary"
                  value={row.roleRequired}
                  onChange={(e) => {
                    const post = choices.find(
                      (c) => c.roleRequired === e.target.value,
                    );
                    if (post) change(row.key, post);
                  }}
                >
                  {choices.map((c) => (
                    <option key={c.roleRequired} value={c.roleRequired}>
                      {ar ? c.labelAr : c.labelEn}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                  aria-label={ar ? "تقديم الخطوة" : "Move up"}
                >
                  <ArrowUp className="w-4 h-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  disabled={index === rows.length - 1}
                  onClick={() => move(index, 1)}
                  aria-label={ar ? "تأخير الخطوة" : "Move down"}
                >
                  <ArrowDown className="w-4 h-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-rose-500"
                  disabled={rows.length === 1}
                  onClick={() =>
                    setRows((all) => all.filter((r) => r.key !== row.key))
                  }
                  aria-label={ar ? "حذف الخطوة" : "Remove step"}
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
              <StepTimeLimitFields
                value={row}
                onChange={(timing) => change(row.key, timing)}
                ar={ar}
              />
            </li>
          ))}
        </ol>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={add}
          disabled={currentStepOrder + rows.length > 20}
          className="gap-1.5 self-start"
        >
          <Plus className="w-4 h-4" />
          {ar ? "إضافة توقيع" : "Add a signature"}
        </Button>

        <label className="space-y-1.5 text-xs font-semibold block">
          <span>{ar ? "سبب التغيير (اختياري)" : "Reason (optional)"}</span>
          <Input
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" onClick={onClose}>
            {ar ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            type="button"
            onClick={() => save.mutate()}
            disabled={save.isPending || invalid}
          >
            {save.isPending && (
              <Loader2 className="w-4 h-4 me-2 animate-spin" />
            )}
            {ar ? "حفظ المسار" : "Save Route"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
