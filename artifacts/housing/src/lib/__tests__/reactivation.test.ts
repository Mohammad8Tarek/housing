import { describe, it, expect } from "vitest";
import { canReactivateStatus } from "../reactivation";

describe("canReactivateStatus", () => {
  it("shows the button only for people who left the company", () => {
    expect(canReactivateStatus("DEPARTED")).toBe(true);
    expect(canReactivateStatus("terminated")).toBe(true);
    expect(canReactivateStatus("LEFT")).toBe(false);
    expect(canReactivateStatus("TRANSFERRED")).toBe(false);
    expect(canReactivateStatus(undefined)).toBe(false);
  });
});
