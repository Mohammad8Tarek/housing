import { describe, expect, it } from "vitest";
import {
  checkPolicyCompliance,
  getLevelTargetCapacity,
} from "@workspace/report-rows";

// A property whose level list starts with the managers' grade.
const jobLevelPolicies = [
  {
    id: "level_1",
    levelKey: "1",
    name: "Level 1 (Department Heads / GMs)",
    nameAr: "الدرجة الأولى (مدراء العموم)",
    allowedCapacities: [1],
    allowEntire: true,
  },
  {
    id: "level_3",
    levelKey: "3",
    name: "Level 3 (Staff / Technicians)",
    nameAr: "الدرجة الثالثة (الموظفون والفنيون)",
    allowedCapacities: [2, 3],
    allowEntire: false,
  },
];
const settings = { jobLevelPolicies };
const room = { id: 203, capacity: 3, gender: "" };

describe("level matching", () => {
  it("does not put someone with no level under the first grade", () => {
    expect(getLevelTargetCapacity("", settings).levelNameEn).not.toBe(
      "Level 1 (Department Heads / GMs)",
    );
    expect(getLevelTargetCapacity(null, settings).levelNameEn).not.toBe(
      "Level 1 (Department Heads / GMs)",
    );
  });

  it("does not match a short level by a letter inside a grade name", () => {
    // "a" appears in "department heads"; it is not grade 1.
    expect(getLevelTargetCapacity("a", settings).levelNameEn).not.toBe(
      "Level 1 (Department Heads / GMs)",
    );
  });

  it("still matches real levels", () => {
    expect(getLevelTargetCapacity("1", settings).allowedCapacities).toEqual([
      1,
    ]);
    expect(
      getLevelTargetCapacity("level 3", settings).allowedCapacities,
    ).toEqual([2, 3]);
    expect(
      getLevelTargetCapacity("الدرجة الثالثة", settings).allowedCapacities,
    ).toEqual([2, 3]);
  });
});

describe("capacity rule", () => {
  it("is skipped when the person has no level", () => {
    const { violations } = checkPolicyCompliance({
      profile: { id: 1, level: "", gender: "M" },
      room,
      policySettings: settings,
    });
    expect(violations.map((v) => v.code)).toEqual([]);
  });

  it("still flags a manager placed in a 3-bed room", () => {
    const { violations } = checkPolicyCompliance({
      profile: { id: 1, level: "1", gender: "M" },
      room,
      policySettings: settings,
    });
    expect(violations.map((v) => v.code)).toEqual(["CAPACITY_MISMATCH"]);
  });
});
