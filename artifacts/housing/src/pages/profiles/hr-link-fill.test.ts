import { describe, expect, it } from "vitest";
import type { ReviewRow } from "@/pages/settings/components/hr-link-shared";
import { arabicOf, fillFromHr, hrValues, isNewHere } from "./hr-link-fill";

const row = (over: Partial<ReviewRow> = {}): ReviewRow => ({
  code: "50007",
  nameEn: "Samir Nabil",
  nameAr: "سمير نبيل",
  location: "Hotel A",
  department: "kitchen",
  jobTitle: "طباخ",
  level: "",
  hireDate: "2024-01-01",
  gender: null,
  active: true,
  nationalId: "***",
  nationality: "Egyptian",
  dateOfBirth: "1990-02-03",
  phone: "",
  email: "",
  address: "***",
  contractEndDate: "",
  endedContract: "",
  section: "",
  contractType: "",
  contractStartDate: "",
  maritalStatus: "",
  photo: "",
  incomplete: false,
  kind: "new",
  changes: [],
  ...over,
});
const lists = {
  departments: [{ value: "Kitchen", valueAr: "المطبخ" }],
  jobTitles: [{ value: "Cook", valueAr: "طباخ", extraValue: "4" }],
};

describe("hrValues", () => {
  it("uses the lists' own words, and leaves out what this person may not see", () => {
    const { values, hidden } = hrValues(row(), lists);
    expect(values).toMatchObject({
      name: "Samir Nabil",
      department: "Kitchen",
      jobTitle: "Cook",
      level: "4",
      gender: "",
    });
    expect(hidden).toEqual(["nationalId", "address"]);
    expect(values).not.toHaveProperty("nationalId");
  });
  it("keeps HR's words for what is not in the lists", () => {
    const { values } = hrValues(row({ department: "Dive Center" }), lists);
    expect(values.department).toBe("Dive Center");
    expect(arabicOf("Kitchen", lists.departments, () => "x")).toBe("المطبخ");
    expect(arabicOf("", lists.departments, () => "x")).toBe("");
  });
});

describe("fillFromHr", () => {
  const start = { gender: "M", hireDate: "2026-01-01" };

  it("fills what is empty or untouched, and keeps what was typed", () => {
    const r = fillFromHr(
      { ...start, phone: "01000000000", section: "Hot", email: "" },
      start,
      {},
      {
        gender: "F",
        hireDate: "2024-01-01",
        phone: "01111111111",
        section: "hot",
        email: "a@example.com",
      },
    );
    expect(r.set).toEqual({
      gender: "F",
      hireDate: "2024-01-01",
      email: "a@example.com",
    });
    expect(r.typed).toEqual(["phone", "section"]);
    expect(r.kept).toEqual(["phone"]);
  });

  it("never leaves one employee's data beside another's", () => {
    const first = fillFromHr(start, start, {}, { name: "A", phone: "1" });
    const now = { ...start, ...first.set, email: "typed@example.com" };
    const second = fillFromHr(now, start, first.last, {
      name: "B",
      hireDate: "2020-05-05",
    });
    expect(second.set).toEqual({
      name: "B",
      phone: "",
      hireDate: "2020-05-05",
    });
    // A code HR does not have empties the rest too.
    const none = fillFromHr({ ...now, ...second.set }, start, second.last, {});
    expect(none.set).toEqual({ name: "", hireDate: "2026-01-01" });
    expect(none.last).toEqual({});
  });
});

it("knows which codes have a profile here", () => {
  expect(isNewHere(row({ kind: "duplicate" }))).toBe(true);
  expect(isNewHere(row({ kind: "check" }))).toBe(false);
  expect(isNewHere(row({ kind: "same" }))).toBe(false);
});
