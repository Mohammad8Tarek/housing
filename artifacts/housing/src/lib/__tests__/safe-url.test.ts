import { describe, expect, it } from "vitest";
import {
  dataUriMime,
  documentPreviewMime,
  safeMediaSrc,
  safeNavigableUrl,
  safePreviewMime,
} from "../safe-url";

const base = "https://housing.example/app/";

describe("safe-url", () => {
  it("reads and normalises the MIME of a data URI", () => {
    expect(dataUriMime("data:IMAGE/JPG;base64,AAAA")).toBe("image/jpeg");
    expect(dataUriMime("data:text/html;charset=utf-8;base64,AAAA")).toBe(
      "text/html",
    );
    expect(dataUriMime("https://x/y.png")).toBeNull();
  });

  it("never renders script-capable types", () => {
    for (const m of [
      "text/html",
      "image/svg+xml",
      "application/xhtml+xml",
      "text/xml",
      "",
      undefined,
    ]) {
      expect(safePreviewMime(m)).toBe("application/octet-stream");
    }
    expect(safePreviewMime("application/pdf")).toBe("application/pdf");
    expect(safePreviewMime("image/png")).toBe("image/png");
  });

  it("trusts the data URI's MIME over the stored fileType", () => {
    expect(
      documentPreviewMime({
        fileType: "application/pdf",
        fileData: "data:text/html;base64,PHNjcmlwdD4=",
      }),
    ).toBe("application/octet-stream");
    expect(
      documentPreviewMime({
        fileType: "text/html",
        fileData: "data:application/pdf;base64,JVBERg==",
      }),
    ).toBe("application/pdf");
  });

  it("falls back to the file name only when no type was declared", () => {
    expect(
      documentPreviewMime({
        fileName: "scan.pdf",
        fileData: "data:application/octet-stream;base64,JVBERg==",
      }),
    ).toBe("application/pdf");
    expect(
      documentPreviewMime({
        fileName: "scan.pdf",
        fileData: "data:image/svg+xml;base64,PHN2Zz4=",
      }),
    ).toBe("application/octet-stream");
  });

  it("only allows http(s), blob: and relative URLs to be opened", () => {
    expect(safeNavigableUrl("/api/maintenance/1/photo", base)).toBe(
      "https://housing.example/api/maintenance/1/photo",
    );
    expect(safeNavigableUrl("https://cdn.example/a.png", base)).toBe(
      "https://cdn.example/a.png",
    );
    for (const bad of [
      "javascript:alert(1)",
      " JaVaScRiPt:alert(1)",
      "java\nscript:alert(1)",
      "vbscript:x",
      "data:text/html,<script>alert(1)</script>",
    ]) {
      expect(safeNavigableUrl(bad, base)).toBeNull();
    }
  });

  it("accepts only previewable data URIs as media sources", () => {
    expect(safeMediaSrc("data:image/png;base64,AAAA")).toBe(
      "data:image/png;base64,AAAA",
    );
    expect(safeMediaSrc("data:image/svg+xml;base64,AAAA")).toBeNull();
    expect(safeMediaSrc("data:text/html;base64,AAAA")).toBeNull();
    expect(safeMediaSrc("javascript:alert(1)")).toBeNull();
  });
});
