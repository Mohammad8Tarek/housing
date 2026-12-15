import { describe, it, expect } from "vitest";
import {
  phoneError,
  nationalIdError,
  emailError,
  nameError,
  codeError,
  intRangeError,
  dateOrderError,
  birthDateError,
  changed,
} from "../field-rules";

describe("field rules (admin app)", () => {
  it("phone", () => {
    expect(phoneError("01012345678", "ar")).toBeNull();
    expect(phoneError("+20 101 234 5678", "en")).toBeNull();
    expect(phoneError("abc", "en")).toMatch(/digits/);
    expect(phoneError("abc", "ar")).toMatch(/أرقام/);
  });
  it("national ID", () => {
    expect(nationalIdError("29001011234567", "en", "Egyptian")).toBeNull();
    expect(nationalIdError("A1234567", "en", "Egyptian")).toBeNull();
    expect(nationalIdError("123", "en")).not.toBeNull();
    expect(nationalIdError("29013011234567", "en")).not.toBeNull();
  });
  it("email, names, codes", () => {
    expect(emailError("x@y.com", "en")).toBeNull();
    expect(emailError("x@y", "en")).not.toBeNull();
    expect(nameError("Ali", "en", "en")).toBeNull();
    expect(nameError("علي", "en", "en")).not.toBeNull();
    expect(nameError("Ali", "en", "ar")).not.toBeNull();
    expect(nameError("Ali 2", "en")).not.toBeNull();
    expect(codeError("EMP-1", "en")).toBeNull();
    expect(codeError("EMP 1", "en")).not.toBeNull();
  });
  it("numbers and dates", () => {
    expect(intRangeError("3", 1, 50, "en")).toBeNull();
    expect(intRangeError("-1", 1, 50, "en")).not.toBeNull();
    expect(intRangeError("2.5", 1, 50, "en")).not.toBeNull();
    expect(dateOrderError("2026-01-02", "2026-01-01", "en")).not.toBeNull();
    expect(dateOrderError("2026-01-02", "2026-01-02", "en")).toBeNull();
    expect(birthDateError("2999-01-01", "en")).not.toBeNull();
    expect(changed(" a ", "a")).toBe(false);
  });
});
