import { describe, expect, it } from "vitest";
import { fiasField } from "../fias-field";

describe("fiasField", () => {
  it("drops the field separator and control bytes", () => {
    expect(fiasField("Ali|RN999")).toBe("AliRN999");
    expect(fiasField("A\u0002B\u0003C\r\nD\u007f")).toBe("ABCD");
  });
  it("drops characters the ASCII frame encoding turns into | or STX/ETX", () => {
    // Buffer.from(..., "ascii") keeps the low byte: U+067C -> 0x7C ("|"),
    // U+0603 -> 0x03 (ETX).
    expect(fiasField("xټy؃z")).toBe("xyz");
  });
  it("keeps ordinary names unchanged", () => {
    expect(fiasField("Mohamed Ali - 10575")).toBe("Mohamed Ali - 10575");
    expect(fiasField("محمد")).toBe("محمد");
    expect(fiasField(null)).toBe("");
    expect(fiasField(101)).toBe("101");
  });
});
