// Every deploy renames the page files. A tab opened before a deploy still asks
// for the old names, so the next page it opens fails to load. Reloading the
// tab picks up the new version.

const LAST_RELOAD_KEY = "sunrise_last_chunk_reload";
/** Guards against a reload loop when the file is really missing. */
const MIN_RELOAD_GAP_MS = 10_000;

/** True when a page's own file could not be loaded (old tab after a deploy). */
export function isStaleBuildError(error: unknown): boolean {
  const e = error as { name?: string; message?: string } | null | undefined;
  if (!e) return false;
  if (e.name === "ChunkLoadError") return true;
  return [
    /failed to fetch dynamically imported module/i, // Chrome, Edge
    /loading dynamically imported module/i, // Firefox
    /importing a module script failed/i, // Safari
    /unable to preload css/i, // Vite, a page's stylesheet
    /disallowed MIME type/i,
  ].some((re) => re.test(e.message ?? ""));
}

/** Reloads once to get the new version. Returns false if it just did. */
export function reloadForNewBuild(
  now: number = Date.now(),
  storage: Pick<Storage, "getItem" | "setItem"> = window.sessionStorage,
  reload: () => void = () => window.location.reload(),
): boolean {
  const last = Number(storage.getItem(LAST_RELOAD_KEY) || 0);
  if (now - last <= MIN_RELOAD_GAP_MS) return false;
  storage.setItem(LAST_RELOAD_KEY, String(now));
  reload();
  return true;
}
