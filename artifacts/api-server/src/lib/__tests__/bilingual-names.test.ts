import { describe, expect, it } from "vitest";
import { enrichProfileBilingual } from "../bilingual-translator";

describe("enrichProfileBilingual keeps saved Arabic names", () => {
  it("fills only the missing Arabic part", () => {
    const out = enrichProfileBilingual({
      firstName: "Ahmed",
      lastName: "Hassan",
      thirdName: "Mahmoud",
      firstNameAr: "أحمدُ المحفوظ",
      lastNameAr: "",
      thirdNameAr: "محمود المحفوظ",
    });
    expect(out.firstNameAr).toBe("أحمدُ المحفوظ");
    expect(out.thirdNameAr).toBe("محمود المحفوظ");
    expect(out.lastNameAr).toBeTruthy();
    expect(out.lastNameAr).not.toMatch(/[a-zA-Z]/);
  });

  it("replaces an Arabic field that holds English letters", () => {
    const out = enrichProfileBilingual({
      firstName: "Ahmed",
      lastName: "Hassan",
      firstNameAr: "Ahmed",
      lastNameAr: "حسن المحفوظ",
    });
    expect(out.firstNameAr).not.toMatch(/[a-zA-Z]/);
    expect(out.lastNameAr).toBe("حسن المحفوظ");
  });

  it("does not clear a saved Arabic third name when the English one is empty", () => {
    const out = enrichProfileBilingual({
      firstName: "Ahmed",
      lastName: "Hassan",
      thirdName: "",
      firstNameAr: "",
      lastNameAr: "",
      thirdNameAr: "محمود",
    });
    expect(out.thirdNameAr).toBe("محمود");
  });
});
