import { describe, it, expect } from "vitest";
import {
  phoneIssue,
  nationalIdIssue,
  emailIssue,
  nameIssue,
  codeIssue,
  firstFieldIssue,
  dateRangeIssue,
  birthDateIssue,
  parseDay,
  intRangeIssue,
  roomNumberIssue,
  normalizeDigits,
  notPastDayIssue,
  cairoToday,
} from "../field-rules.js";
import { CreateWorkerBody } from "../schemas.js";
import { CreateFamilyVisitBody } from "../../routes/hosting-requests/shared.js";
import { profileFieldIssue } from "../../routes/profiles/shared.js";

describe("phone", () => {
  it("accepts Egyptian, international and Arabic-digit numbers", () => {
    expect(phoneIssue("01012345678")).toBeNull();
    expect(phoneIssue("+20 101 234 5678")).toBeNull();
    expect(phoneIssue("(065) 344-1234")).toBeNull();
    expect(phoneIssue("٠١٠١٢٣٤٥٦٧٨")).toBeNull();
  });
  it("rejects letters and wrong lengths", () => {
    expect(phoneIssue("call me")).not.toBeNull();
    expect(phoneIssue("010abc5678")).not.toBeNull();
    expect(phoneIssue("12345")).not.toBeNull();
    expect(phoneIssue("1234567890123456")).not.toBeNull();
  });
});

describe("national ID / passport", () => {
  it("accepts a valid Egyptian ID and foreign passports", () => {
    expect(nationalIdIssue("29001011234567", "Egyptian")).toBeNull();
    expect(nationalIdIssue("30512311234567")).toBeNull();
    expect(nationalIdIssue("A12345678", "Egyptian")).toBeNull();
    expect(nationalIdIssue("P1234567", "Indian")).toBeNull();
    expect(nationalIdIssue("123456789", "American")).toBeNull();
  });
  it("rejects bad Egyptian IDs and junk", () => {
    expect(nationalIdIssue("2900101123456", "مصري")).not.toBeNull(); // 13 digits
    expect(nationalIdIssue("29013011234567")).not.toBeNull(); // month 13
    expect(nationalIdIssue("19001011234567")).not.toBeNull(); // starts with 1
    expect(nationalIdIssue("29002301234567")).not.toBeNull(); // 30 Feb
    expect(nationalIdIssue("ahmedali")).not.toBeNull(); // a name, no digits
    expect(nationalIdIssue("abc")).not.toBeNull();
    expect(nationalIdIssue("12 34/56")).not.toBeNull();
    expect(nationalIdIssue("احمد محمد")).not.toBeNull();
  });
});

describe("email, names, codes", () => {
  it("email", () => {
    expect(emailIssue("a.b@sunrise-resorts.com")).toBeNull();
    expect(emailIssue("not-an-email")).not.toBeNull();
    expect(emailIssue("a@b")).not.toBeNull();
  });
  it("names", () => {
    expect(nameIssue("Mohamed O'Neil-Ali", "en")).toBeNull();
    expect(nameIssue("محمد أحمد", "ar")).toBeNull();
    expect(nameIssue("José García")).toBeNull();
    expect(nameIssue("Ahmed2")).not.toBeNull();
    expect(nameIssue("محمد", "en")).not.toBeNull();
    expect(nameIssue("Mohamed", "ar")).not.toBeNull();
    expect(nameIssue("a@b")).not.toBeNull();
  });
  it("codes", () => {
    expect(codeIssue("EMP-1023")).toBeNull();
    expect(codeIssue("12345")).toBeNull();
    expect(codeIssue("EMP 1023")).not.toBeNull();
  });
});

describe("dates", () => {
  it("parses ISO and day-first dates and refuses impossible days", () => {
    expect(parseDay("2026-02-28")).toBe("2026-02-28");
    expect(parseDay("28/02/2026")).toBe("2026-02-28");
    expect(parseDay("31/02/2026")).toBe("invalid");
    expect(parseDay("2026-13-01")).toBe("invalid");
    expect(parseDay("2026-05-01T10:00:00.000Z")).toBe("2026-05-01");
  });
  it("end before start", () => {
    expect(dateRangeIssue("2026-05-10", "2026-05-10")).toBeNull();
    expect(dateRangeIssue("2026-05-10", "2026-05-09")).not.toBeNull();
    expect(dateRangeIssue("2026-05-10", null)).toBeNull();
  });
  it("birth date", () => {
    expect(birthDateIssue("1990-05-01")).toBeNull();
    expect(birthDateIssue("2999-01-01")).not.toBeNull();
    expect(birthDateIssue("1800-01-01")).not.toBeNull();
  });
  it("not in the past", () => {
    expect(notPastDayIssue(cairoToday(), "d")).toBeNull();
    expect(notPastDayIssue("2020-01-01", "d")).not.toBeNull();
  });
});

describe("numbers and room numbers", () => {
  const l = { ar: "س", en: "N" };
  it("whole numbers in range", () => {
    expect(intRangeIssue(4, 1, 50, "c", l)).toBeNull();
    expect(intRangeIssue("0", 1, 50, "c", l)).not.toBeNull();
    expect(intRangeIssue(-3, 0, 50, "c", l)).not.toBeNull();
    expect(intRangeIssue(2.5, 1, 50, "c", l)).not.toBeNull();
  });
  it("room numbers", () => {
    expect(roomNumberIssue("A-101", "r", l)).toBeNull();
    expect(roomNumberIssue("أرضي", "r", l)).toBeNull();
    expect(roomNumberIssue("101#", "r", l)).not.toBeNull();
  });
  it("normalizes Arabic digits", () => {
    expect(normalizeDigits("٢٩٠")).toBe("290");
  });
});

describe("firstFieldIssue and profiles", () => {
  it("skips unchanged values so older records still save", () => {
    const prev = { phone: "N/A", email: "old" };
    expect(
      firstFieldIssue(
        prev,
        { phone: "phone", email: "email" },
        { previous: prev },
      ),
    ).toBeNull();
    expect(
      firstFieldIssue({ phone: "N/A2" }, { phone: "phone" }, { previous: prev })
        ?.field,
    ).toBe("phone");
  });
  it("profile: Arabic name field, contract dates", () => {
    expect(profileFieldIssue({ firstNameAr: "Ahmed" })?.field).toBe(
      "firstNameAr",
    );
    expect(
      profileFieldIssue({
        hireDate: "2026-05-01",
        contractEndDate: "2026-04-01",
      })?.field,
    ).toBe("contractEndDate");
    expect(
      profileFieldIssue({
        firstName: "Ahmed",
        firstNameAr: "أحمد",
        nationalId: "29001011234567",
        nationality: "Egyptian",
        phone: "01012345678",
        hireDate: "2026-05-01",
        contractEndDate: "2027-05-01",
      }),
    ).toBeNull();
  });
});

describe("schemas", () => {
  it("worker phone and ID", () => {
    expect(
      CreateWorkerBody.safeParse({ name: "Ali", phone: "0101234567" }).success,
    ).toBe(true);
    expect(
      CreateWorkerBody.safeParse({ name: "Ali", phone: "abc" }).success,
    ).toBe(false);
    expect(CreateWorkerBody.safeParse({ name: "Ali9" }).success).toBe(false);
  });
  it("family visit dates and counts", () => {
    const base = {
      numberOfRooms: 1,
      familyMembersCount: 3,
      fromDate: "2026-12-20",
      toDate: "2026-12-25",
      consumedDays: 5,
    };
    expect(CreateFamilyVisitBody.safeParse(base).success).toBe(true);
    expect(
      CreateFamilyVisitBody.safeParse({ ...base, toDate: "2026-12-19" })
        .success,
    ).toBe(false);
    expect(
      CreateFamilyVisitBody.safeParse({ ...base, familyMembersCount: 2.5 })
        .success,
    ).toBe(false);
    expect(
      CreateFamilyVisitBody.safeParse({ ...base, fromDate: "31/02/2026" })
        .success,
    ).toBe(false);
  });
});

describe("server name transliteration", () => {
  it("folds accented Latin letters into Arabic", async () => {
    const { transliterateNameToken } =
      await import("../../lib/bilingual-translator.js");
    for (const name of ["José", "Müller", "Søren", "Łukasz"]) {
      expect(transliterateNameToken(name, "ar")).not.toMatch(/[A-Za-zÀ-ɏ]/);
    }
  });
});
