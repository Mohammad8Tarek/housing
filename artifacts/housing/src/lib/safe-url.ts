/**
 * Helpers for showing user-uploaded files (profile documents, ticket photos)
 * without letting one run script in the app's origin. Stored values are
 * base64 data URIs or links; only a short list of inert MIME types is ever
 * rendered or opened, everything else is downloaded as a plain binary file.
 */

/** MIME types the browser may render inline (image tag, PDF viewer). */
export const PREVIEWABLE_MIMES: readonly string[] = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];

export const OCTET_STREAM = "application/octet-stream";

export function normalizeMime(mime: string | null | undefined): string {
  const m = (mime || "").split(";")[0].trim().toLowerCase();
  return m === "image/jpg" || m === "image/pjpeg" ? "image/jpeg" : m;
}

/** The MIME type a data URI declares, or null when it is not a data URI. */
export function dataUriMime(value: string | null | undefined): string | null {
  if (!value || !/^data:/i.test(value)) return null;
  const header = value.slice(5, value.indexOf(","));
  return normalizeMime(header.split(";")[0]) || null;
}

/** `mime` if it is safe to render, otherwise application/octet-stream. */
export function safePreviewMime(mime: string | null | undefined): string {
  const m = normalizeMime(mime);
  return PREVIEWABLE_MIMES.includes(m) ? m : OCTET_STREAM;
}

const EXTENSION_MIMES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/** Previewable MIME type implied by a file name's extension, if any. */
export function mimeFromFileName(name: string | null | undefined): string {
  const ext = (name || "").toLowerCase().split(".").pop() || "";
  return EXTENSION_MIMES[ext] || "";
}

/**
 * Pick the type to render with: the declared type if it is previewable; the
 * fallback only when nothing specific was declared (empty / octet-stream);
 * application/octet-stream for any other declared type (HTML, SVG, ...).
 */
export function pickPreviewMime(
  declared: string | null | undefined,
  fallback?: string | null,
): string {
  const d = normalizeMime(declared);
  if (PREVIEWABLE_MIMES.includes(d)) return d;
  if (!d || d === OCTET_STREAM) return safePreviewMime(fallback);
  return OCTET_STREAM;
}

/**
 * The MIME type a stored document may be rendered as. For a data URI the
 * declared type inside the data wins over the separately stored fileType.
 */
export function documentPreviewMime(doc: {
  fileName?: string | null;
  fileData?: string | null;
  fileType?: string | null;
}): string {
  const byName = mimeFromFileName(doc.fileName);
  const fromData = dataUriMime(doc.fileData);
  if (fromData !== null) {
    return pickPreviewMime(fromData, pickPreviewMime(doc.fileType, byName));
  }
  return pickPreviewMime(doc.fileType, byName);
}

/**
 * Return the absolute URL if `value` is an http(s) or blob: URL (relative
 * paths resolve against the app), otherwise null. Blocks javascript:, data:,
 * vbscript: and any other scheme, including obfuscated spellings, because the
 * browser's own URL parser decides.
 */
export function safeNavigableUrl(
  value: string | null | undefined,
  base: string = typeof window !== "undefined"
    ? window.location.href
    : "http://localhost/",
): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === "http:" ||
      url.protocol === "https:" ||
      url.protocol === "blob:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** True for a base64 data URI of a type that is safe to render inline. */
export function isPreviewableDataUri(
  value: string | null | undefined,
): boolean {
  const mime = dataUriMime(value);
  return !!mime && PREVIEWABLE_MIMES.includes(mime);
}

/**
 * A value that may be used as the src of an <img>/<iframe> or opened in a new
 * tab: a navigable URL or a previewable data URI. Anything else gives null.
 */
export function safeMediaSrc(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/^\s*data:/i.test(value)) {
    return isPreviewableDataUri(value.trim()) ? value.trim() : null;
  }
  return safeNavigableUrl(value);
}

/** Open a URL produced by this module in a new tab without an opener. */
export function openInNewTab(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}
