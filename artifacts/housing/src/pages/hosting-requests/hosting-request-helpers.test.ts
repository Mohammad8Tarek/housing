import { describe, expect, it } from "vitest";
import { returnedOneStepBack } from "./hosting-request-helpers";

const base = { status: "in_signing", rejectionReason: "check the room" };

describe("returnedOneStepBack", () => {
  it("gives the returning step and the reason to the signer before it", () => {
    expect(
      returnedOneStepBack({ ...base, currentStepOrder: 1, rejectedAtStep: 2 }),
    ).toEqual({ byStep: 2, reason: "check the room" });
  });

  it("is over once that signer signs again", () => {
    expect(
      returnedOneStepBack({ ...base, currentStepOrder: 2, rejectedAtStep: 2 }),
    ).toBeNull();
  });

  it("leaves other requests alone", () => {
    expect(
      returnedOneStepBack({ status: "in_signing", currentStepOrder: 1 }),
    ).toBeNull();
    for (const status of ["returned", "rejected", "approved"])
      expect(
        returnedOneStepBack({
          ...base,
          status,
          currentStepOrder: 1,
          rejectedAtStep: 2,
        }),
      ).toBeNull();
  });
});
