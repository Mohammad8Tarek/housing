import { describe, expect, it } from "vitest";
import {
  DOCUMENT_MIME_TYPES,
  IMAGE_MIME_TYPES,
  MAX_DOCUMENT_BYTES,
  isSafeImageReference,
  parseBase64DataUri,
  sanitizeProfileDocuments,
} from "../upload-validation";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const uri = (mime: string, body = "hello world!") =>
  `data:${mime};base64,${b64(body)}`;

describe("parseBase64DataUri", () => {
  it("accepts allowed types and normalises the MIME", () => {
    const r = parseBase64DataUri(uri("IMAGE/JPG"), IMAGE_MIME_TYPES, 1000);
    expect(r).toMatchObject({ ok: true, mime: "image/jpeg", bytes: 12 });
    if (r.ok)
      expect(r.dataUri.startsWith("data:image/jpeg;base64,")).toBe(true);
  });

  it("rejects script-capable or unknown types", () => {
    for (const m of [
      "text/html",
      "image/svg+xml",
      "application/xhtml+xml",
      "text/xml",
      "application/octet-stream",
    ]) {
      expect(parseBase64DataUri(uri(m), DOCUMENT_MIME_TYPES, 1000)).toEqual({
        ok: false,
        error: "type",
      });
    }
  });

  it("rejects non-base64 and malformed values", () => {
    for (const v of [
      "data:image/png,<svg onload=alert(1)>",
      "javascript:alert(1)",
      "https://example.com/a.png",
      "data:image/png;base64,***",
      "data:image/png;base64,",
      42,
    ]) {
      expect(parseBase64DataUri(v, IMAGE_MIME_TYPES, 1000).ok).toBe(false);
    }
  });

  it("enforces the size cap on decoded bytes", () => {
    expect(
      parseBase64DataUri(
        uri("image/png", "x".repeat(101)),
        IMAGE_MIME_TYPES,
        100,
      ),
    ).toEqual({ ok: false, error: "size" });
    expect(
      parseBase64DataUri(
        uri("image/png", "x".repeat(100)),
        IMAGE_MIME_TYPES,
        100,
      ).ok,
    ).toBe(true);
  });
});

describe("sanitizeProfileDocuments", () => {
  it("stores the vetted MIME, not the client's fileType", () => {
    const r = sanitizeProfileDocuments([
      {
        fileName: "../a.pdf",
        fileType: "text/html",
        fileData: uri("application/pdf"),
      },
    ]);
    expect(r).toEqual({
      ok: true,
      docs: [
        {
          fileName: "a.pdf",
          fileType: "application/pdf",
          fileData: uri("application/pdf"),
        },
      ],
    });
  });

  it("rejects a new HTML document", () => {
    const r = sanitizeProfileDocuments([
      {
        fileName: "x.pdf",
        fileType: "application/pdf",
        fileData: uri("text/html"),
      },
    ]);
    expect(r.ok).toBe(false);
  });

  it("keeps documents that are already stored unchanged", () => {
    const legacy = {
      fileName: "old.gif",
      fileType: "image/gif",
      fileData: uri("image/gif"),
    };
    const r = sanitizeProfileDocuments(
      [{ ...legacy, fileType: "text/html" }],
      [legacy],
    );
    expect(r).toEqual({ ok: true, docs: [legacy] });
  });

  it("rejects documents above the limit", () => {
    const big = `data:application/pdf;base64,${"A".repeat(
      Math.ceil((MAX_DOCUMENT_BYTES * 4) / 3) + 8,
    )}`;
    expect(
      sanitizeProfileDocuments([{ fileName: "b.pdf", fileData: big }]).ok,
    ).toBe(false);
  });
});

describe("isSafeImageReference", () => {
  it("allows raster data URIs and http(s) links", () => {
    expect(isSafeImageReference(null)).toBe(true);
    expect(isSafeImageReference("")).toBe(true);
    expect(isSafeImageReference(uri("image/jpeg"))).toBe(true);
    expect(isSafeImageReference("https://cdn.example/a.jpg")).toBe(true);
  });
  it("rejects SVG, HTML and other schemes", () => {
    expect(isSafeImageReference(uri("image/svg+xml"))).toBe(false);
    expect(isSafeImageReference(uri("text/html"))).toBe(false);
    expect(isSafeImageReference("javascript:alert(1)")).toBe(false);
    expect(isSafeImageReference("/relative.png")).toBe(false);
  });
});
