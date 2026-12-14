import { describe, expect, it } from "vitest";
import { resolveLookupSelectValue, withCurrentOption } from "../lookup-select";

const departments = [
  { id: 1, value: "Front Office", valueAr: "المكاتب الأمامية" },
  { id: 2, value: "Kitchen", valueAr: "المطبخ" },
];
const toEn = (ar: string) => (ar === "الأمن" ? "Security" : "");

describe("resolveLookupSelectValue", () => {
  it("returns the option that matches exactly or ignoring case/spaces", () => {
    expect(resolveLookupSelectValue("Kitchen", "", departments)).toBe(
      "Kitchen",
    );
    expect(resolveLookupSelectValue("  kitchen ", "", departments)).toBe(
      "Kitchen",
    );
  });

  it("uses the Arabic value when the English side is empty or Arabic", () => {
    expect(resolveLookupSelectValue("", "المطبخ", departments)).toBe("Kitchen");
    expect(resolveLookupSelectValue(null, " المطبخ ", departments)).toBe(
      "Kitchen",
    );
    expect(resolveLookupSelectValue("المطبخ", "", departments)).toBe("Kitchen");
  });

  it("keeps a stored English value that is not in the list", () => {
    expect(resolveLookupSelectValue("Indian Chef Expat", "", [])).toBe(
      "Indian Chef Expat",
    );
    // An Arabic match never replaces a different stored English value.
    expect(resolveLookupSelectValue("Culinary", "المطبخ", departments)).toBe(
      "Culinary",
    );
  });

  it("falls back to translating the Arabic value, else empty", () => {
    expect(resolveLookupSelectValue("", "الأمن", departments, toEn)).toBe(
      "Security",
    );
    expect(resolveLookupSelectValue("", "", departments, toEn)).toBe("");
  });
});

describe("withCurrentOption", () => {
  it("leaves the list alone when the value is in it or empty", () => {
    expect(withCurrentOption(departments, "Kitchen")).toEqual(departments);
    expect(withCurrentOption(departments, "")).toEqual(departments);
  });

  it("adds a stored value that is missing from the list", () => {
    const out = withCurrentOption(departments, "Laundry", "المغسلة");
    expect(out[0]).toEqual({
      id: "current:Laundry",
      value: "Laundry",
      valueAr: "المغسلة",
    });
    expect(out).toHaveLength(3);
  });

  it("takes the missing value from the full pool when it is there", () => {
    const out = withCurrentOption(
      [departments[0]],
      "Kitchen",
      null,
      departments,
    );
    expect(out).toEqual([departments[1], departments[0]]);
  });
});
