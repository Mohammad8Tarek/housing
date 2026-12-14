/**
 * Validation for files that are uploaded inline as base64 data URIs
 * (profile documents, maintenance photos). Stored values are later turned
 * into Blobs / opened in the browser, so only a short allowlist of inert
 * types is accepted: never HTML, SVG, XML or anything else a browser could
 * run script from.
 */

export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const DOCUMENT_MIME_TYPES = ["application/pdf", ...IMAGE_MIME_TYPES];

/** Same limit the admin UI enforces before upload (5 MB per document). */
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
/** Same limit the public room-service page enforces (8 MB per photo). */
export const MAX_PUBLIC_PHOTO_BYTES = 8 * 1024 * 1024;

export type DataUriError = "format" | "type" | "size";

export type ParsedDataUri =
  | { ok: true; mime: string; bytes: number; dataUri: string }
  | { ok: false; error: DataUriError };

const DATA_URI_RE =
  /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)((?:;[a-z0-9.+-]+=[^;,]*)*);base64,([A-Za-z0-9+/]+={0,2})$/i;

function normalizeMime(mime: string): string {
  const m = mime.trim().toLowerCase();
  return m === "image/jpg" || m === "image/pjpeg" ? "image/jpeg" : m;
}

/**
 * Parse a base64 data URI and check its MIME type against `allowed` and its
 * decoded size against `maxBytes`. The returned `dataUri` carries the
 * normalised MIME type, so what is stored always matches what was checked.
 */
export function parseBase64DataUri(
  value: unknown,
  allowed: readonly string[],
  maxBytes: number,
): ParsedDataUri {
  if (typeof value !== "string") return { ok: false, error: "format" };
  // Cheap length check before running the regex over a huge string.
  if (value.length > Math.ceil((maxBytes * 4) / 3) + 256) {
    return { ok: false, error: "size" };
  }
  const m = DATA_URI_RE.exec(value);
  if (!m || m[3].length % 4 !== 0) return { ok: false, error: "format" };
  const mime = normalizeMime(m[1]);
  if (!allowed.includes(mime)) return { ok: false, error: "type" };
  const b64 = m[3];
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const bytes = (b64.length / 4) * 3 - padding;
  if (bytes <= 0) return { ok: false, error: "format" };
  if (bytes > maxBytes) return { ok: false, error: "size" };
  return { ok: true, mime, bytes, dataUri: `data:${mime};base64,${b64}` };
}

export interface ProfileDocumentInput {
  fileName?: unknown;
  fileType?: unknown;
  fileData?: unknown;
}

export interface ProfileDocumentRow {
  fileName: string;
  fileType: string;
  fileData: string;
}

export type SanitizedDocuments =
  | { ok: true; docs: ProfileDocumentRow[] }
  | { ok: false; error: string; fileName: string };

function cleanFileName(name: unknown): string {
  const s = typeof name === "string" ? name : "";
  // No path parts or control characters; keep it to a sane length.
  const base =
    s
      .split(/[\\/]/)
      .pop()!
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim() || "document";
  return base.slice(0, 255);
}

function documentError(error: DataUriError, fileName: string): string {
  const mb = Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024));
  if (error === "size")
    return `الملف "${fileName}" أكبر من ${mb} ميجابايت (Document "${fileName}" exceeds ${mb} MB)`;
  if (error === "type")
    return `نوع الملف "${fileName}" غير مسموح. المسموح: PDF أو PNG أو JPEG أو WEBP (Document "${fileName}" type not allowed. Allowed: PDF, PNG, JPEG, WEBP)`;
  return `الملف "${fileName}" غير صالح (Document "${fileName}" is not a valid file upload)`;
}

/**
 * Validate the profile documents sent by the client. `existing` holds the
 * rows already stored for the profile: a submitted document whose data is
 * byte-identical to a stored one is kept as stored (the admin UI resends every
 * document on each edit, and older uploads predate this check), anything new
 * must be an allowed data URI within the size limit.
 */
export function sanitizeProfileDocuments(
  input: unknown,
  existing: readonly ProfileDocumentRow[] = [],
): SanitizedDocuments {
  if (input == null) return { ok: true, docs: [] };
  if (!Array.isArray(input)) {
    return { ok: false, error: documentError("format", ""), fileName: "" };
  }
  const stored = new Map<string, ProfileDocumentRow>();
  for (const row of existing) {
    if (row.fileData) stored.set(row.fileData, row);
  }
  const docs: ProfileDocumentRow[] = [];
  for (const raw of input as ProfileDocumentInput[]) {
    if (!raw || typeof raw !== "object") continue;
    const fileName = cleanFileName(raw.fileName);
    const fileData = typeof raw.fileData === "string" ? raw.fileData : "";
    if (!fileData) continue; // nothing to store
    const prior = stored.get(fileData);
    if (prior) {
      docs.push({
        fileName,
        fileType: prior.fileType,
        fileData: prior.fileData,
      });
      continue;
    }
    const parsed = parseBase64DataUri(
      fileData,
      DOCUMENT_MIME_TYPES,
      MAX_DOCUMENT_BYTES,
    );
    if (!parsed.ok) {
      return {
        ok: false,
        error: documentError(parsed.error, fileName),
        fileName,
      };
    }
    docs.push({ fileName, fileType: parsed.mime, fileData: parsed.dataUri });
  }
  return { ok: true, docs };
}

const RASTER_DATA_IMAGE_RE =
  /^data:image\/(png|jpe?g|pjpeg|webp|gif|bmp|avif|heic|heif)(;[a-z0-9.+-]+=[^;,]*)*;base64,/i;

/**
 * Loose check for image references staff attach to tickets: an http(s) URL or
 * a base64 raster image data URI. Rejects everything a browser could execute
 * when the value is opened (SVG, HTML, javascript: and other schemes).
 */
export function isSafeImageReference(value: unknown): boolean {
  if (value == null || value === "") return true;
  if (typeof value !== "string") return false;
  if (/^https?:\/\/[^\s]+$/i.test(value)) return true;
  return RASTER_DATA_IMAGE_RE.test(value);
}

export const PUBLIC_PHOTO_ERROR =
  "الصورة يجب أن تكون PNG أو JPEG أو WEBP بحجم لا يتجاوز 8 ميجابايت (Photo must be a PNG, JPEG or WEBP image up to 8 MB)";
export const IMAGE_REFERENCE_ERROR =
  "رابط الصورة غير صالح (Photo must be an image upload or an http(s) link)";
