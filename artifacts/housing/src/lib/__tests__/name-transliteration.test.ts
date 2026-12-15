import { describe, expect, it } from "vitest";
import { transliterateToken } from "../bilingual-name-engine";

describe("English to Arabic name transliteration", () => {
  it("never leaves Latin letters, even for accented names", () => {
    const names = [
      "Mohamed",
      "José",
      "Müller",
      "Zoë",
      "Björn",
      "Łukasz",
      "Søren",
      "François",
      "Xavier",
    ];
    for (const name of names) {
      const ar = transliterateToken(name, "ar");
      expect(ar, name).not.toBe("");
      expect(ar, name).not.toMatch(/[A-Za-zÀ-ɏ]/);
    }
  });
});
