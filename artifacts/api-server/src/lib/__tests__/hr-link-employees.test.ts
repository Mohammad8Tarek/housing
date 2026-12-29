import { describe, expect, it } from "vitest";
import {
  HrRowSchema,
  hrDate,
  profileChanges,
  profileFinder,
  reviewRow,
  toHrEmployee,
} from "../hr-link/employees";

const hr = (over: object = {}) =>
  toHrEmployee(
    HrRowSchema.parse({
      EmployeeCode: "50007",
      Name: "Mohamed Samir Hassan",
      Arabic_Name: "محمد سمير حسن",
      LocationName: "White Hills",
      DepartmentName: "Kitchen",
      PositionName: "Cook",
      LevelName: "Level 4",
      HiringDate: "/Date(1388527200000)/",
      Active: true,
      ...over,
    }),
  )!;
const profile = (over: object = {}) => ({
  id: 1,
  profileId: "50007",
  firstName: "Mohamed",
  lastName: "Samir",
  thirdName: "Hassan",
  fourthName: "",
  firstNameAr: "محمد",
  lastNameAr: "سمير",
  thirdNameAr: "حسن",
  fourthNameAr: "",
  department: "Kitchen",
  departmentAr: "المطبخ",
  jobTitle: "Cook",
  jobTitleAr: "طباخ",
  level: "4",
  hireDate: "2014-01-01",
  companyName: "White Hills",
  ...over,
});

describe("an employee as HR sends it", () => {
  it("keeps only the known fields", () => {
    const row = HrRowSchema.parse({
      EmployeeCode: 50007,
      Name: " A  B ",
      Secret: "x",
      Internal: "y",
    });
    expect(row.EmployeeCode).toBe("50007");
    expect(row.Name).toBe("A B");
    expect("Secret" in row).toBe(false);
    expect("Internal" in row).toBe(false);
  });

  it("reads the hiring date as the day it was in Egypt", () => {
    expect(hrDate("/Date(1388527200000)/")).toBe("2014-01-01");
    // Midnight in summer time (UTC+3)
    expect(hrDate("/Date(1719781200000)/")).toBe("2024-07-01");
    expect(hrDate("2014-01-01T00:00:00")).toBe("2014-01-01");
  });

  it("does not guess a date that could be read two ways, or an empty one", () => {
    expect(hrDate("03/04/2014")).toBe("");
    expect(hrDate("/Date(-62135596800000)/")).toBe("");
    expect(hrDate("", "")).toBe("");
  });

  it("does not guess a gender HR does not give", () => {
    expect(hr().gender).toBe(null);
    expect(hr({ Sex: 2 }).gender).toBe("F");
    expect(hr({ Gender: "Male" }).gender).toBe("M");
  });

  it("takes the level's code, or the number in its name", () => {
    expect(hr().level).toBe("4");
    expect(hr({ LevelCode: "2" }).level).toBe("2");
  });

  it("drops a row with no number or no name", () => {
    expect(toHrEmployee(HrRowSchema.parse({ Name: "A" }))).toBe(null);
    expect(toHrEmployee(HrRowSchema.parse({ EmployeeCode: "1" }))).toBe(null);
  });
});

describe("comparing with the profiles here", () => {
  it("adds someone new, but not someone who has left", () => {
    expect(reviewRow(hr(), undefined).kind).toBe("new");
    expect(reviewRow(hr({ Active: false }), undefined).kind).toBe("inactive");
  });

  it("finds a profile whose number was typed with zeros in front", () => {
    const find = profileFinder([{ profileId: "0129" }, { profileId: "7" }]);
    expect(find("129")?.profileId).toBe("0129");
    expect(find("7")?.profileId).toBe("7");
    expect(find("29")).toBe(undefined);
  });

  it("changes nothing when both say the same", () => {
    expect(reviewRow(hr(), profile()).kind).toBe("same");
  });

  it("lists what HR has that we do not", () => {
    const row = reviewRow(
      hr({ DepartmentName: "Front Office", LevelName: "Level 3" }),
      profile({ companyName: "" }),
    );
    expect(row.kind).toBe("update");
    expect(row.changes).toEqual([
      { field: "department", from: "Kitchen", to: "Front Office" },
      { field: "level", from: "4", to: "3" },
      { field: "worksAt", from: "", to: "White Hills" },
    ]);
  });

  it("does not empty a field HR left empty, or replace the hotel's wording", () => {
    const e = hr({ DepartmentName: "", PositionName: null, HiringDate: null });
    expect(profileChanges(e, profile({ companyName: "WH" })).changes).toEqual(
      [],
    );
  });

  it("keeps a fuller name than HR has", () => {
    const e = hr({ Name: "Mohamed Samir", Arabic_Name: "محمد سمير" });
    expect(reviewRow(e, profile()).kind).toBe("same");
  });

  it("takes an Arabic department we already hold for the same one", () => {
    expect(reviewRow(hr({ DepartmentName: "المطبخ" }), profile()).kind).toBe(
      "same",
    );
  });

  it("asks a person when the number belongs to another name", () => {
    const other = profile({
      firstName: "Mohamed",
      lastName: "Ali",
      thirdName: "Fathy",
      firstNameAr: "محمد",
      lastNameAr: "علي",
      thirdNameAr: "فتحي",
    });
    const row = reviewRow(hr(), other);
    expect(row.kind).toBe("check");
    expect(row.savedName).toBe("محمد علي فتحي");
  });

  it("accepts another English spelling when the Arabic name agrees", () => {
    const row = reviewRow(hr({ Name: "Mohammed Sameer Hasan" }), profile());
    expect(row.kind).toBe("update");
  });
});
