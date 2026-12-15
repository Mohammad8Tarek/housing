import sharp from "sharp";
import { logger } from "./logger.js";

const MAX_WIDTH = 1600;
const WEBP_QUALITY = 80;
// A small file can still declare huge dimensions (a "decompression bomb"):
// sharp would allocate width x height x 4 bytes to decode it. 40 MP covers
// any phone camera; above that sharp refuses to decode and the upload keeps
// its original bytes, as for any other resize failure.
export const MAX_INPUT_PIXELS = 40_000_000;
const DATA_IMAGE_RE =
  /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/i;

/**
 * Perf (Rule 3 — images): shrink an oversized image data-URL to at most
 * 1600px wide and re-encode it as WebP q80, returning a new data-URL. Uploads
 * are stored as raw base64 data-URLs, so this keeps the stored payload (and
 * every later response that serves it) small.
 *
 * It is deliberately forgiving: non-image data-URLs (e.g. PDFs), animated
 * GIFs, and anything that fails to decode are returned UNCHANGED, and ANY
 * sharp failure degrades to the original. Resizing must never break an upload.
 */
export async function shrinkImageDataUrl<T extends string | null | undefined>(
  value: T,
): Promise<T> {
  if (!value) return value;
  const m = DATA_IMAGE_RE.exec(value);
  if (!m) return value; // not a supported image data-URL (e.g. a PDF)
  if (m[1].toLowerCase() === "gif") return value; // may be animated — leave it

  try {
    const input = Buffer.from(m[2], "base64");
    const img = sharp(input, {
      failOn: "none",
      limitInputPixels: MAX_INPUT_PIXELS,
    });
    const meta = await img.metadata();
    const needsResize = (meta.width ?? 0) > MAX_WIDTH;

    const pipeline = img.rotate(); // honor EXIF orientation
    if (needsResize) {
      pipeline.resize({ width: MAX_WIDTH, withoutEnlargement: true });
    }
    const out = await pipeline.webp({ quality: WEBP_QUALITY }).toBuffer();

    // If the image was already small and WebP saved nothing, keep the original.
    if (!needsResize && out.length >= input.length) return value;

    return `data:image/webp;base64,${out.toString("base64")}` as T;
  } catch (err) {
    logger.warn({ err }, "[image-resize] keeping original (resize failed)");
    return value;
  }
}
