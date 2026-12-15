import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { HrChange } from "../hr-diff";

function shown(change: HrChange, value: string, ar: boolean) {
  if (!value) return ar ? "(فاضي)" : "(empty)";
  if (change.key === "gender") {
    if (value === "M") return ar ? "ذكر" : "Male";
    if (value === "F") return ar ? "أنثى" : "Female";
  }
  return value;
}

/**
 * Lists what an HR fetch would change on a profile being edited. Every row is
 * ticked; the picked rows are copied into the form, and nothing is saved until
 * the form's own Save.
 */
export function HrChangesDialog({
  open,
  ar,
  changes,
  onApply,
  onCancel,
}: {
  open: boolean;
  ar: boolean;
  changes: HrChange[];
  onApply: (picked: HrChange[]) => void;
  onCancel: () => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (open) setPicked(new Set(changes.map((c) => c.key)));
  }, [open, changes]);

  const toggle = (key: string, on: boolean) =>
    setPicked((p) => {
      const n = new Set(p);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });

  const Arrow = ar ? ArrowLeft : ArrowRight;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onCancel();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {ar ? "البيانات اللي جاية من الـ HR" : "Data from HR"}
          </DialogTitle>
          <DialogDescription>
            {ar
              ? "شيل العلامة من أي خانة مش عايز تغيرها. اللي هتختاره هيتحط في الفورم، وما هيتحفظش غير لما تدوس حفظ."
              : "Untick anything you want to keep as it is. What you pick is put in the form and only saved when you press Save."}
          </DialogDescription>
        </DialogHeader>
        <div className="divide-y rounded-md border">
          {changes.map((c) => {
            const id = `hr-change-${c.key}`;
            return (
              <label
                key={c.key}
                htmlFor={id}
                className="flex cursor-pointer items-start gap-3 p-3 hover:bg-muted/40"
              >
                <Checkbox
                  id={id}
                  className="mt-0.5"
                  checked={picked.has(c.key)}
                  onCheckedChange={(v) => toggle(c.key, v === true)}
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-sm font-medium">
                    {ar ? c.labelAr : c.labelEn}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted-foreground line-through decoration-muted-foreground/50">
                      {shown(c, c.from, ar)}
                    </span>
                    <Arrow className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="font-medium text-primary">
                      {shown(c, c.to, ar)}
                    </span>
                  </div>
                </div>
              </label>
            );
          })}
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>
            {ar ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            type="button"
            disabled={picked.size === 0}
            onClick={() => onApply(changes.filter((c) => picked.has(c.key)))}
          >
            {ar
              ? `حط المختار في الفورم (${picked.size})`
              : `Put selected in the form (${picked.size})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
