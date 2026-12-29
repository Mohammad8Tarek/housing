import { describe, expect, it } from "vitest";
import {
  HrRowSchema,
  hrDate,
  idOwnerFinder,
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
    expect(hr({ Gender: "Female" }).gender).toBe("F");
    expect(hr({ Gender: "Male" }).gender).toBe("M");
    // Digit 13 of a valid national ID says it too.
    expect(hr({ IdNumber: "29001011234527" }).gender).toBe("F");
    expect(hr({ IdNumber: "29001011234537" }).gender).toBe("M");
  });

  it("takes the level's code, or the number in its name", () => {
    expect(hr().level).toBe("4");
    expect(hr({ LevelCode: "2" }).level).toBe("2");
  });

  it("cleans personal data, and leaves out what cannot be right", () => {
    expect(
      hr({
        IdNumber: "٢٩٠٠١٠١١٢٣٤٥٦٧",
        Nationality: "مصرية",
        Mobile: "0100-000 0000 / 0111 111 1111",
        Email: "A@Example.com",
        BirthDate: "/Date(631144800000)/",
      }),
    ).toMatchObject({
      nationalId: "29001011234567",
      nationality: "Egyptian",
      phone: "01000000000",
      email: "a@example.com",
      dateOfBirth: "1990-01-01",
    });
    expect(
      hr({
        IdNumber: "29013011234567",
        Nationality: "Religion",
        Mobile: "-",
        Email: "none",
        BirthDate: "/Date(-62135596800000)/",
      }),
    ).toMatchObject({
      nationalId: "",
      nationality: "",
      phone: "",
      email: "",
      dateOfBirth: "",
    });
    expect(hr({ IdNumber: "29001011234567" }).dateOfBirth).toBe("1990-01-01");
  });

  it("does not take a contract end that has passed", () => {
    expect(hr({ ContractExpireDate: "/Date(1388527200000)/" })).toMatchObject({
      contractEndDate: "",
      endedContract: "2014-01-01",
    });
    expect(hr({ ContractExpireDate: "2099-05-01" })).toMatchObject({
      contractEndDate: "2099-05-01",
      endedContract: "",
    });
    expect(hr({ ContractExpireDate: "9999-12-31" }).contractEndDate).toBe("");
  });

  it("reads the section, the contract and the marital status", () => {
    expect(
      hr({
        SectionName: "Pastry",
        ContractType: "Yearly",
        ContractDate: "2026-01-01",
        MaritalStatus: "متزوج ويعول",
        Amount: 5000,
      }),
    ).toMatchObject({
      section: "Pastry",
      contractType: "Yearly",
      contractStartDate: "2026-01-01",
      maritalStatus: "MARRIED",
    });
    for (const [raw, status] of [
      ["Single", "SINGLE"],
      ["أعزب", "SINGLE"],
      ["Widow", "WIDOWED"],
      ["مطلقة", "DIVORCED"],
      ["2", ""],
    ])
      expect(hr({ MaritalStatus: raw }).maritalStatus).toBe(status);
    expect(JSON.stringify(hr({ Amount: 987654 }))).not.toContain("987654");
  });

  it("accepts a picture only as a picture", () => {
    expect(hr({ Photo: "data:image/png;base64,iVBORw==" }).photo).not.toBe("");
    expect(hr({ Photo: "data:text/html;base64,iVBORw==" }).photo).toBe("");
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

  it("fills personal data in, but asks before replacing what was typed", () => {
    const e = hr({
      IdNumber: "29001011234567",
      Mobile: "01000000000",
      Nationality: "Egyptian",
      Gender: "Male",
    });
    const mine = profile({
      nationalId: "",
      phone: "01111111111",
      nationality: "مصري",
      dateOfBirth: "1990-01-01",
      gender: "M",
    });
    const row = reviewRow(e, mine);
    expect(row.kind).toBe("update");
    expect(row.changes).toEqual([
      { field: "nationalId", from: "", to: "29001011234567" },
      { field: "phone", from: "01111111111", to: "01000000000", typed: true },
    ]);
    expect(profileChanges(e, mine).columns).toEqual({
      nationalId: "29001011234567",
    });
    expect(profileChanges(e, mine, true).columns).toEqual({
      nationalId: "29001011234567",
      phone: "01000000000",
    });
    expect(reviewRow(e, { ...mine, nationalId: "29001011234567" }).kind).toBe(
      "differs",
    );
    expect(
      reviewRow(e, {
        ...mine,
        nationalId: "29001011234567",
        phone: "+20 100 000 0000",
      }).kind,
    ).toBe("same");
  });

  it("leaves an open contract open", () => {
    const e = hr({ ContractExpireDate: "2099-05-01" });
    expect(profileChanges(e, profile({ openContract: true })).changes).toEqual(
      [],
    );
    expect(profileChanges(e, profile()).columns).toEqual({
      contractEndDate: "2099-05-01",
    });
  });

  it("does not give two profiles one national ID", () => {
    const other = {
      ...profile(),
      profileId: "900",
      nationalId: "29001011234567",
    };
    const mine = profile({ nationalId: "" });
    const find = idOwnerFinder([other, mine]);
    const e = hr({ IdNumber: "29001011234567", Gender: "Male" });
    const added = reviewRow(e, undefined, find(e));
    expect(added.kind).toBe("duplicate");
    expect(added.idOwner).toBe("900 محمد سمير حسن");
    const updated = reviewRow(e, mine, find(e, mine));
    expect(updated.changes.map((c) => c.field)).toEqual([
      "dateOfBirth",
      "gender",
    ]);
    expect(find(e, other)).toBe(undefined);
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
