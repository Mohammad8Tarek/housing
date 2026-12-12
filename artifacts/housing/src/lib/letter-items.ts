import { escapeHtml } from "./html-escape";

/**
 * Custody items on the housing (HR) letter.
 *
 * Before a letter prints, the user ticks the items the person actually
 * received and sets each quantity (LetterItemsHost). Only the ticked items
 * are printed, in both the Arabic and English letters.
 */

export type LetterItem = {
  key: string;
  en: string;
  ar: string;
  qty: number;
};

/** The standard list, in print order, with the usual quantity. */
export const LETTER_ITEMS: readonly LetterItem[] = [
  { key: "roomKeys", en: "Room Keys", ar: "مفاتيح الغرفة", qty: 1 },
  { key: "keyCard", en: "Key Card", ar: "كارت الدخول", qty: 1 },
  { key: "bed", en: "Bed", ar: "السرير", qty: 1 },
  { key: "mattress", en: "Mattress", ar: "المرتبة", qty: 1 },
  { key: "pillow", en: "Pillow", ar: "الوسادة", qty: 2 },
  { key: "wardrobe", en: "Wardrobe", ar: "خزانة ملابس", qty: 1 },
  { key: "desk", en: "Desk", ar: "المكتب", qty: 1 },
  { key: "chair", en: "Chair", ar: "الكرسي", qty: 1 },
  { key: "curtains", en: "Curtains", ar: "الستائر", qty: 1 },
  { key: "trashCan", en: "Trash Can", ar: "سلة مهملات", qty: 1 },
  { key: "acRemote", en: "AC Remote", ar: "ريموت مكيف", qty: 1 },
];

export const MIN_ITEM_QTY = 1;
export const MAX_ITEM_QTY = 99;

/** One row of the picker: the item, whether it is ticked, and its quantity. */
export type LetterItemChoice = LetterItem & { checked: boolean };

/** Picker starting state: every item ticked with its usual quantity. */
export function defaultLetterItemChoices(): LetterItemChoice[] {
  return LETTER_ITEMS.map((item) => ({ ...item, checked: true }));
}

/** Keep a typed or stepped quantity a whole number from 1 to 99. */
export function clampItemQty(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < MIN_ITEM_QTY) return MIN_ITEM_QTY;
  return Math.min(n, MAX_ITEM_QTY);
}

/** The ticked items, in list order, as they go on the letter. */
export function selectedLetterItems(
  choices: readonly LetterItemChoice[],
): LetterItem[] {
  return choices
    .filter((c) => c.checked)
    .map(({ key, en, ar, qty }) => ({ key, en, ar, qty: clampItemQty(qty) }));
}

/** Table rows for the Arabic letter's custody receipt (HTML print). */
export function custodyRowsHtmlAr(items: readonly LetterItem[]): string {
  return items
    .map(
      (item, i) =>
        `<tr><td style="text-align:center">${i + 1}</td><td>${escapeHtml(item.ar)}</td><td style="text-align:center">${clampItemQty(item.qty)}</td><td></td><td></td></tr>`,
    )
    .join("\n      ");
}

// ── Picker registry (same pattern as print-preview.ts) ─────────────────────

type Picker = (ar: boolean) => Promise<LetterItem[] | null>;

let picker: Picker | null = null;

/** Called by LetterItemsHost on mount; returns an unregister function. */
export function registerLetterItemsPicker(fn: Picker): () => void {
  picker = fn;
  return () => {
    if (picker === fn) picker = null;
  };
}

/**
 * Ask the user which items were handed over. Resolves with the ticked items,
 * or null if they cancelled. Without a mounted host (tests, odd embeds) it
 * falls back to the full standard list so printing still works.
 */
export function pickLetterItems(ar: boolean): Promise<LetterItem[] | null> {
  if (picker) return picker(ar);
  return Promise.resolve(LETTER_ITEMS.map((item) => ({ ...item })));
}
