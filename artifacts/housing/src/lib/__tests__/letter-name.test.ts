import { describe, expect, it } from "vitest";
import { letterNameAr } from "../letter-name";

// Profiles keep the second (father's) name in lastName: parts 1-4 map to
// first, last, third, fourth. The Arabic housing letter must read them in
// that order.
describe("letterNameAr (Arabic housing letter name)", () => {
  it("reads first, second, third, fourth names in order", () => {
    expect(
      letterNameAr({
        firstNameAr: "محمد",
        lastNameAr: "أحمد",
        thirdNameAr: "علي",
        fourthNameAr: "حسن",
      }),
    ).toBe("محمد أحمد علي حسن");
  });

  it("skips empty parts", () => {
    expect(
      letterNameAr({
        firstNameAr: "سارة",
        lastNameAr: "محمود",
        thirdNameAr: "",
        fourthNameAr: "  ",
      }),
    ).toBe("سارة محمود");
  });

  it("falls back to nameAr when the parts are empty", () => {
    expect(letterNameAr({ nameAr: " منى خالد " })).toBe("منى خالد");
  });

  it("falls back to the English name in the same order", () => {
    // Already-Arabic English fields pass through unchanged, so the order is visible.
    expect(
      letterNameAr({
        firstName: "محمد",
        lastName: "أحمد",
        thirdName: "علي",
        fourthName: "حسن",
      }),
    ).toBe("محمد أحمد علي حسن");
  });

  it("returns a dash when there is no name", () => {
    expect(letterNameAr({})).toBe("—");
    expect(letterNameAr(null)).toBe("—");
  });
});
