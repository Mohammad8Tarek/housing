/**
 * Unified in-app print preview.
 *
 * One print preview modal is mounted once at the app root (PrintPreviewHost).
 * Any code — report tabs, the luxury report engine, exports — calls
 * `showPrintPreview(html)` to render a full HTML document in an isolated
 * iframe with a Print button, instead of opening a popup window (which popup
 * blockers silently block) or auto-printing.
 *
 * The HTML passed in should be "embed" style: a complete document WITHOUT its
 * own toolbar or auto-print <script> (the modal supplies the print control).
 */

type Opener = (html: string) => void;

let opener: Opener | null = null;

/** Called by PrintPreviewHost on mount; returns an unregister function. */
export function registerPrintPreview(fn: Opener): () => void {
  opener = fn;
  return () => {
    if (opener === fn) opener = null;
  };
}

/** Is the in-app preview host mounted? */
export function hasPrintPreviewHost(): boolean {
  return opener !== null;
}

/**
 * Show `html` in the shared in-app print preview. If the host is not mounted
 * (should not happen in the app), fall back to printing via an invisible
 * iframe on the current document — never a popup window.
 */
export function showPrintPreview(html: string): void {
  if (opener) {
    opener(html);
    return;
  }

  if (typeof document === "undefined") return;
  try {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText =
      "position:fixed;left:-9999px;top:-9999px;width:1024px;height:768px;border:0;opacity:0;pointer-events:none;";
    document.body.appendChild(frame);
    const doc = frame.contentWindow?.document || frame.contentDocument;
    if (doc) {
      doc.open();
      doc.write(html);
      doc.close();
      const go = () => {
        try {
          frame.contentWindow?.focus();
          frame.contentWindow?.print();
        } catch {
          /* ignore */
        }
      };
      frame.onload = go;
      setTimeout(go, 500);
      setTimeout(() => frame.remove(), 60_000);
    }
  } catch {
    /* ignore */
  }
}
