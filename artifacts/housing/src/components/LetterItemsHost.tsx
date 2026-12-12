import { useEffect, useRef, useState } from "react";
import { Minus, Plus, Printer } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  clampItemQty,
  defaultLetterItemChoices,
  MAX_ITEM_QTY,
  MIN_ITEM_QTY,
  registerLetterItemsPicker,
  selectedLetterItems,
  type LetterItem,
  type LetterItemChoice,
} from "@/lib/letter-items";

/**
 * App-level host for the housing letter's custody list. Mounted once near the
 * app root; every "print housing letter" button goes through
 * pickLetterItems(), which opens this dialog so the user can tick the items
 * the person received and set each quantity before the letter prints.
 */
export function LetterItemsHost() {
  const [open, setOpen] = useState(false);
  const [ar, setAr] = useState(false);
  const [choices, setChoices] = useState<LetterItemChoice[]>(
    defaultLetterItemChoices,
  );
  const resolveRef = useRef<((items: LetterItem[] | null) => void) | null>(
    null,
  );

  const finish = (items: LetterItem[] | null) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setOpen(false);
    resolve?.(items);
  };

  useEffect(
    () =>
      registerLetterItemsPicker(
        (isAr) =>
          new Promise((resolve) => {
            // A newer print request replaces one that is still open.
            resolveRef.current?.(null);
            resolveRef.current = resolve;
            setAr(isAr);
            setChoices(defaultLetterItemChoices());
            setOpen(true);
          }),
      ),
    [],
  );

  const update = (key: string, patch: Partial<LetterItemChoice>) =>
    setChoices((prev) =>
      prev.map((c) => (c.key === key ? { ...c, ...patch } : c)),
    );

  const checkedCount = choices.filter((c) => c.checked).length;
  const allChecked = checkedCount === choices.length;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) finish(null);
      }}
    >
      <DialogContent
        className="max-w-md"
        dir={ar ? "rtl" : "ltr"}
        srTitle={ar ? "العهد المستلمة" : "Items handed over"}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Printer className="w-4 h-4 text-primary" />
            {ar ? "العهد المستلمة" : "Items handed over"}
          </DialogTitle>
          <DialogDescription>
            {ar
              ? "علّم على اللي اتسلم فعلاً وحدد العدد. اللي متعلّم عليه بس هو اللي هيطلع في الخطاب."
              : "Tick what was actually handed over and set the quantity. Only ticked items print on the letter."}
          </DialogDescription>
        </DialogHeader>

        <div className="flex justify-end">
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs"
            onClick={() =>
              setChoices((prev) =>
                prev.map((c) => ({ ...c, checked: !allChecked })),
              )
            }
          >
            {allChecked
              ? ar
                ? "إلغاء الكل"
                : "Clear all"
              : ar
                ? "تحديد الكل"
                : "Select all"}
          </Button>
        </div>

        <ul className="max-h-[55vh] overflow-y-auto divide-y rounded-md border">
          {choices.map((c) => {
            const id = `letter-item-${c.key}`;
            return (
              <li
                key={c.key}
                className="flex items-center justify-between gap-3 px-3 py-2"
              >
                <label
                  htmlFor={id}
                  className="flex flex-1 items-center gap-2 text-sm cursor-pointer"
                >
                  <Checkbox
                    id={id}
                    checked={c.checked}
                    onCheckedChange={(v) =>
                      update(c.key, { checked: v === true })
                    }
                  />
                  <span className={c.checked ? "" : "text-muted-foreground"}>
                    {ar ? c.ar : c.en}
                  </span>
                </label>
                <div className="flex items-center gap-1" dir="ltr">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-7 w-7"
                    disabled={!c.checked || c.qty <= MIN_ITEM_QTY}
                    aria-label={ar ? "تقليل العدد" : "Decrease quantity"}
                    onClick={() =>
                      update(c.key, { qty: clampItemQty(c.qty - 1) })
                    }
                  >
                    <Minus className="w-3 h-3" />
                  </Button>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={MIN_ITEM_QTY}
                    max={MAX_ITEM_QTY}
                    value={c.qty}
                    disabled={!c.checked}
                    aria-label={ar ? `عدد ${c.ar}` : `${c.en} quantity`}
                    onChange={(e) =>
                      update(c.key, { qty: clampItemQty(e.target.value) })
                    }
                    className="h-7 w-10 rounded-md border bg-background text-center text-sm disabled:opacity-50"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-7 w-7"
                    disabled={!c.checked || c.qty >= MAX_ITEM_QTY}
                    aria-label={ar ? "زيادة العدد" : "Increase quantity"}
                    onClick={() =>
                      update(c.key, { qty: clampItemQty(c.qty + 1) })
                    }
                  >
                    <Plus className="w-3 h-3" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" size="sm" onClick={() => finish(null)}>
            {ar ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            size="sm"
            className="gap-1"
            onClick={() => finish(selectedLetterItems(choices))}
          >
            <Printer className="w-3.5 h-3.5" />
            {ar
              ? `طباعة (${checkedCount} صنف)`
              : `Print (${checkedCount} item${checkedCount === 1 ? "" : "s"})`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
