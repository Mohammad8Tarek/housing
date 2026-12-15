import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

export function FieldError({ message }: { message?: string | null }) {
  if (!message) return null;
  return <p className="text-xs text-destructive">{message}</p>;
}

/** Asks before a profile form with unsaved changes is closed. */
export function DiscardChangesDialog({
  open,
  ar,
  onKeepEditing,
  onDiscard,
}: {
  open: boolean;
  ar: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onKeepEditing();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {ar ? "تقفل من غير ما تحفظ؟" : "Close without saving?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {ar
              ? "فيه بيانات اتكتبت ولسه ما اتحفظتش، ولو قفلت هتضيع."
              : "You have changes that are not saved yet. Closing now discards them."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onKeepEditing}>
            {ar ? "كمّل التعديل" : "Keep editing"}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={onDiscard}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {ar ? "اقفل من غير حفظ" : "Discard changes"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Department / job title field. Picked from the list it is one control, with
 * the Arabic name filled from the list and shown under it; typed by hand it
 * shows an English and an Arabic box.
 */
export function BilingualLookupField({
  ar,
  label,
  required,
  canPick,
  manual,
  onToggleManual,
  picker,
  enValue,
  arValue,
  onEnChange,
  onArChange,
  enPlaceholder,
  arPlaceholder,
  error,
}: {
  ar: boolean;
  label: string;
  required?: boolean;
  canPick: boolean;
  manual: boolean;
  onToggleManual: () => void;
  picker: ReactNode;
  enValue: string;
  arValue: string;
  onEnChange: (v: string) => void;
  onArChange: (v: string) => void;
  enPlaceholder: string;
  arPlaceholder: string;
  error?: string | null;
}) {
  const picking = canPick && !manual;
  return (
    <div className="space-y-1.5" data-invalid={error ? "true" : undefined}>
      <div className="flex items-center justify-between gap-2">
        <Label className="text-sm font-medium">
          {label}
          {required && <span className="text-destructive"> *</span>}
        </Label>
        {canPick && (
          <button
            type="button"
            onClick={onToggleManual}
            className="text-[11px] text-primary hover:underline font-medium"
          >
            {manual
              ? ar
                ? "اختيار من القائمة"
                : "Pick from list"
              : ar
                ? "كتابة يدوية"
                : "Type by hand"}
          </button>
        )}
      </div>
      {picking ? (
        <>
          {picker}
          <p className="text-[11px] text-muted-foreground">
            {ar ? "بالعربي: " : "In Arabic: "}
            <span dir="rtl" className="font-medium text-foreground">
              {arValue || "—"}
            </span>
          </p>
        </>
      ) : (
        <div className="grid grid-cols-1 gap-2">
          <Input
            value={enValue}
            onChange={(e) => onEnChange(e.target.value)}
            placeholder={enPlaceholder}
            dir="ltr"
            aria-invalid={error ? true : undefined}
            className={`h-9 w-full ${error ? "border-destructive" : ""}`}
          />
          <Input
            value={arValue}
            onChange={(e) => onArChange(e.target.value)}
            placeholder={arPlaceholder}
            dir="rtl"
            className="h-9 w-full"
          />
        </div>
      )}
      <FieldError message={error} />
    </div>
  );
}

/**
 * Save / Cancel bar that stays at the bottom of the scrolling dialog. Its
 * negative margins match the dialog body's padding (p-4, sm:p-6).
 */
export function StickyFormFooter({ children }: { children: ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 -mx-4 -mb-4 mt-4 flex justify-end gap-2 border-t bg-background px-4 py-3 shadow-[0_-4px_12px_-8px_rgba(0,0,0,0.15)] sm:-mx-6 sm:-mb-6 sm:px-6">
      {children}
    </div>
  );
}
