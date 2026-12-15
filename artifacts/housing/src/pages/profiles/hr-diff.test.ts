import { describe, expect, it } from "vitest";
import { hrChanges, type HrFormFields } from "./hr-diff";

const base: HrFormFields = {
  firstName: "ARJAY",
  lastName: "DALAY",
  thirdName: "ARROYO",
  fourthName: "",
  firstNameAr: "أرجاي",
  lastNameAr: "دالاي",
  thirdNameAr: "أرويو",
  fourthNameAr: "",
  nationalId: "P6001909A",
  nationality: "Filipino",
  phone: "",
  email: "",
  address: "Philippines",
  gender: "M",
  dateOfBirth: "1986-06-29T00:00:00.000Z",
  emergencyContact: "",
  hireDate: "2024-01-10",
  contractEndDate: "",
  department: "Kitchen",
  departmentAr: "المطبخ",
  jobTitle: "Cook",
  jobTitleAr: "طباخ",
  level: "Staff",
  companyName: "Sunrise Hotel",
};

const lists = {
  departments: [{ value: "Kitchen", valueAr: "المطبخ" }],
  jobTitles: [
    { value: "Cook", valueAr: "طباخ", extraValue: "Staff" },
    {
      value: "Chef de Partie",
      valueAr: "شيف دي بارتي",
      extraValue: "Supervisor",
    },
  ],
};

describe("hrChanges", () => {
  it("returns nothing when HR matches the form, ignoring case, spaces and time", () => {
    const changes = hrChanges(
      base,
      {
        firstName: "Arjay",
        lastName: "Dalay",
        thirdName: "Arroyo",
        nationalId: "p6001909a",
        dateOfBirth: "1986-06-29",
        gender: "M",
        department: "kitchen",
        jobTitle: "Cook",
      },
      lists,
    );
    expect(changes).toEqual([]);
  });

  it("never clears a field HR leaves empty", () => {
    const changes = hrChanges(
      base,
      { phone: "", email: null, address: "   ", hireDate: "" },
      lists,
    );
    expect(changes).toEqual([]);
  });

  it("lists filled and changed fields with the old and new values", () => {
    const changes = hrChanges(
      base,
      { phone: "+201001112222", hireDate: "2023-05-01 00:00:00" },
      lists,
    );
    expect(changes.map((c) => [c.key, c.from, c.to])).toEqual([
      ["phone", "", "+201001112222"],
      ["hireDate", "2024-01-10", "2023-05-01"],
    ]);
    expect(changes[1].patch).toEqual({ hireDate: "2023-05-01" });
  });

  it("maps a job title to the list spelling, its Arabic and its level", () => {
    const changes = hrChanges(base, { jobTitleAr: "شيف دي بارتي" }, lists);
    expect(changes.map((c) => c.key)).toEqual(["jobTitle", "level"]);
    expect(changes[0].patch).toEqual({
      jobTitle: "Chef de Partie",
      jobTitleAr: "شيف دي بارتي",
    });
    expect(changes[1].patch).toEqual({ level: "Supervisor" });
  });

  it("replaces all name parts together", () => {
    const changes = hrChanges(
      base,
      {
        firstName: "ARJAY",
        lastName: "DALAY",
        thirdName: "ARROYO",
        fourthName: "CRUZ",
      },
      lists,
    );
    expect(changes).toHaveLength(1);
    expect(changes[0].to).toBe("ARJAY DALAY ARROYO CRUZ");
    expect(changes[0].patch.fourthName).toBe("CRUZ");
  });
});
