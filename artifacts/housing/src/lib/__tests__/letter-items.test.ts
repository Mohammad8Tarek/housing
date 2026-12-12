import { afterEach, describe, expect, it } from "vitest";
import {
  LETTER_ITEMS,
  clampItemQty,
  custodyRowsHtmlAr,
  defaultLetterItemChoices,
  pickLetterItems,
  registerLetterItemsPicker,
  selectedLetterItems,
} from "../letter-items";

describe("housing letter custody items", () => {
  it("starts with every item ticked at its usual quantity", () => {
    const choices = defaultLetterItemChoices();
    expect(choices).toHaveLength(LETTER_ITEMS.length);
    expect(choices.every((c) => c.checked)).toBe(true);
    expect(choices.find((c) => c.key === "pillow")?.qty).toBe(2);
    expect(choices.find((c) => c.key === "roomKeys")?.qty).toBe(1);
  });

  it("does not share state between pickers", () => {
    const a = defaultLetterItemChoices();
    a[0].qty = 5;
    expect(defaultLetterItemChoices()[0].qty).toBe(1);
    expect(LETTER_ITEMS[0].qty).toBe(1);
  });

  it("keeps quantities whole numbers from 1 to 99", () => {
    expect(clampItemQty(3)).toBe(3);
    expect(clampItemQty("4")).toBe(4);
    expect(clampItemQty(2.7)).toBe(2);
    expect(clampItemQty(0)).toBe(1);
    expect(clampItemQty(-3)).toBe(1);
    expect(clampItemQty("")).toBe(1);
    expect(clampItemQty("abc")).toBe(1);
    expect(clampItemQty(500)).toBe(99);
  });

  it("prints only the ticked items, in list order, with their quantities", () => {
    const choices = defaultLetterItemChoices().map((c) => ({
      ...c,
      checked: c.key === "roomKeys" || c.key === "pillow",
      qty: c.key === "pillow" ? 3 : c.qty,
    }));
    expect(selectedLetterItems(choices)).toEqual([
      { key: "roomKeys", en: "Room Keys", ar: "مفاتيح الغرفة", qty: 1 },
      { key: "pillow", en: "Pillow", ar: "الوسادة", qty: 3 },
    ]);
  });

  it("prints nothing when nothing is ticked", () => {
    const choices = defaultLetterItemChoices().map((c) => ({
      ...c,
      checked: false,
    }));
    expect(selectedLetterItems(choices)).toEqual([]);
    expect(custodyRowsHtmlAr([])).toBe("");
  });

  it("builds numbered Arabic rows with the chosen quantity", () => {
    const html = custodyRowsHtmlAr([
      { key: "bed", en: "Bed", ar: "السرير", qty: 1 },
      { key: "pillow", en: "Pillow", ar: "الوسادة", qty: 4 },
    ]);
    const rows = html.split("\n").map((r) => r.trim());
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain(">1</td><td>السرير</td>");
    expect(rows[1]).toContain(">2</td><td>الوسادة</td>");
    expect(rows[1]).toContain('<td style="text-align:center">4</td>');
  });

  it("escapes item names in the Arabic rows", () => {
    const html = custodyRowsHtmlAr([
      { key: "x", en: "x", ar: "<b>x</b>", qty: 1 },
    ]);
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});

describe("pickLetterItems", () => {
  let unregister: (() => void) | null = null;
  afterEach(() => {
    unregister?.();
    unregister = null;
  });

  it("uses the mounted picker and passes the language", async () => {
    let seenAr: boolean | null = null;
    unregister = registerLetterItemsPicker(async (ar) => {
      seenAr = ar;
      return [{ key: "desk", en: "Desk", ar: "المكتب", qty: 1 }];
    });
    await expect(pickLetterItems(true)).resolves.toEqual([
      { key: "desk", en: "Desk", ar: "المكتب", qty: 1 },
    ]);
    expect(seenAr).toBe(true);
  });

  it("passes on a cancel as null", async () => {
    unregister = registerLetterItemsPicker(async () => null);
    await expect(pickLetterItems(false)).resolves.toBeNull();
  });

  it("falls back to the full list when no picker is mounted", async () => {
    await expect(pickLetterItems(false)).resolves.toEqual(
      LETTER_ITEMS.map((i) => ({ ...i })),
    );
  });
});
