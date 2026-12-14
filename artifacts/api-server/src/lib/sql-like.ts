/**
 * LIKE / ILIKE pattern helpers.
 *
 * User input put inside a `%…%` pattern must have its own wildcards escaped,
 * or `%` and `_` in a search box match anything (and turn a search into a
 * prefix / pattern oracle). PostgreSQL's default LIKE escape character is the
 * backslash, so `\`, `%` and `_` are prefixed with one.
 */
export function escapeLikePattern(input: string): string {
  return String(input ?? "").replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** `%input%` with the input's own wildcards escaped. */
export function containsPattern(input: string): string {
  return `%${escapeLikePattern(input)}%`;
}
