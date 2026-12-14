// Helpers for lookup-backed <Select>s in edit forms (department, job title…).
//
// A Radix <Select> only shows its value when an <SelectItem> carries exactly
// that value. A stored value written in another form than the lookup list
// (other case/spacing, only the Arabic side filled, a value no longer in the
// list) therefore opens the dropdown EMPTY, and saving it as-is used to blank
// or overwrite the field. These helpers find the option the stored value
// stands for, and keep the stored value selectable when no option matches.

export type LookupSelectOption = {
  id: number | string;
  value: string;
  valueAr?: string | null;
};

const norm = (s: unknown) =>
  String(s ?? "")
    .trim()
    .toLowerCase();

const ARABIC = /[؀-ۿ]/;

/**
 * The value a lookup Select should show (and save) for a stored value:
 * - the option whose value equals it (exactly, then ignoring case/spaces);
 * - when the stored value is empty or Arabic text, the option whose Arabic
 *   value equals the stored Arabic value (or the Arabic stored value);
 * - otherwise the stored value itself, or `fromArabic(currentAr)` when the
 *   English side is empty (the same fallback the save path already used).
 */
export function resolveLookupSelectValue(
  current: string | null | undefined,
  currentAr: string | null | undefined,
  options: readonly LookupSelectOption[],
  fromArabic?: (ar: string) => string,
): string {
  const cur = String(current ?? "").trim();
  if (cur) {
    const exact = options.find((o) => o.value === cur);
    if (exact) return exact.value;
    const loose = options.find((o) => norm(o.value) === norm(cur));
    if (loose) return loose.value;
  }

  const curIsArabic = !!cur && ARABIC.test(cur);
  if (!cur || curIsArabic) {
    const arKeys = [norm(currentAr), curIsArabic ? norm(cur) : ""].filter(
      Boolean,
    );
    const byAr = options.find(
      (o) => !!o.valueAr && arKeys.includes(norm(o.valueAr)),
    );
    if (byAr) return byAr.value;
  }

  if (cur) return cur;
  const ar = String(currentAr ?? "").trim();
  return ar && fromArabic ? String(fromArabic(ar) ?? "").trim() : "";
}

/**
 * `options` with `value` guaranteed among them: taken from `pool` when it is
 * there (e.g. a job title outside the department filter), otherwise added as
 * an extra option, so the Select can show the stored value.
 */
export function withCurrentOption<T extends LookupSelectOption>(
  options: readonly T[],
  value: string,
  valueAr?: string | null,
  pool: readonly T[] = options,
): Array<T | LookupSelectOption> {
  if (!value || options.some((o) => o.value === value)) return [...options];
  const fromPool = pool.find((o) => o.value === value);
  const extra: T | LookupSelectOption = fromPool ?? {
    id: `current:${value}`,
    value,
    valueAr: valueAr || null,
  };
  return [extra, ...options];
}
