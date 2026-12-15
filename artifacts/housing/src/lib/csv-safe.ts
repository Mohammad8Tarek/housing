// CSV files are opened in Excel, which runs a cell that starts with = + - @
// (or a tab / carriage return before one) as a formula. A resident or guest
// name such as =HYPERLINK(...) would then run on the admin's machine. Such a
// cell gets a leading apostrophe so Excel shows it as text. Plain numbers
// (-5, +201001234567, 3.5) are left alone: they are not formulas and keep
// opening as before.

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?\d[\d\s.,]*$/;

/** `value` as text that a spreadsheet will not run as a formula. */
export function spreadsheetSafe(value: unknown): string {
  const s = value == null ? "" : String(value);
  if (!FORMULA_START.test(s) || PLAIN_NUMBER.test(s)) return s;
  return `'${s}`;
}
