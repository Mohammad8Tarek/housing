import { describe, expect, it, vi } from "vitest";

const seen: any[] = [];
vi.mock("sharp", () => ({
  default: (input: Buffer, opts: any) => {
    seen.push(opts);
    return {
      metadata: async () => {
        throw new Error("Input image exceeds pixel limit");
      },
    };
  },
}));

const { shrinkImageDataUrl, MAX_INPUT_PIXELS } =
  await import("../image-resize");

describe("shrinkImageDataUrl", () => {
  it("caps the pixels sharp will decode and keeps the original on refusal", async () => {
    const url = `data:image/png;base64,${Buffer.from("x").toString("base64")}`;
    expect(await shrinkImageDataUrl(url)).toBe(url);
    expect(seen[0]?.limitInputPixels).toBe(MAX_INPUT_PIXELS);
    expect(MAX_INPUT_PIXELS).toBeLessThanOrEqual(50_000_000);
  });
});
