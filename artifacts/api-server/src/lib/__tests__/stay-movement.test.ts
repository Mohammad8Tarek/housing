import { describe, it, expect } from "vitest";
import {
  stayMovement,
  stayMovementLabel,
  stayReasons,
  profileStatusMoveLabel,
} from "@workspace/report-rows/stay-movement";

describe("stay movement names (Room Move / Property Move)", () => {
  it("calls a move inside the hotel a Room Move", () => {
    const stay = { status: "TRANSFERRED", notes: "تم النقل إلى الغرفة 305" };
    expect(stayMovement(stay)).toBe("ROOM_MOVE");
    expect(stayMovementLabel(stay, false)).toBe("Room Move");
    expect(stayMovementLabel(stay, true)).toBe("نقل غرفة");
  });

  it("calls a move to another hotel a Property Move, by note or move record", () => {
    expect(
      stayMovement({ status: "TRANSFERRED", notes: "تم النقل إلى فندق X" }),
    ).toBe("PROPERTY_MOVE");
    expect(
      stayMovement({
        status: "TRANSFERRED",
        moveReasonCode: "CROSS_PROPERTY_OUT",
      }),
    ).toBe("PROPERTY_MOVE");
    expect(profileStatusMoveLabel("TRANSFERRED", false)).toBe("Property Move");
  });

  it("keeps the other statuses readable", () => {
    expect(stayMovement({ status: "ACTIVE" })).toBe("ACTIVE");
    expect(stayMovement({ status: "CHECKED_OUT" })).toBe("CHECKED_OUT");
    expect(stayMovement({ status: "ended" })).toBe("CHECKED_OUT");
  });
});

describe("stayReasons", () => {
  it("lists the policy reason and the move reason", () => {
    expect(
      stayReasons(
        {
          status: "TRANSFERRED",
          notes: "تم النقل إلى الغرفة 305",
          policyExceptionReason: "مدير قسم مؤقتاً",
          moveReason: "صيانة التكييف",
        },
        false,
      ),
    ).toBe("Policy: مدير قسم مؤقتاً | Room Move: صيانة التكييف");
  });

  it("drops the hotel route prefix from a property move reason", () => {
    expect(
      stayReasons(
        {
          status: "TRANSFERRED",
          notes: "تم النقل إلى فندق B",
          checkOutReason: "نقل بين الفنادق: A ← B | طلب الإدارة",
        },
        true,
      ),
    ).toBe("نقل فندق: طلب الإدارة");
  });

  it("falls back to the reason written in an older move note", () => {
    expect(
      stayReasons(
        {
          status: "TRANSFERRED",
          notes: "تم النقل إلى الغرفة 2 | السبب: ضوضاء",
        },
        false,
      ),
    ).toBe("Room Move: ضوضاء");
  });

  it("gives the check-out reason for a check-out, and nothing when none", () => {
    expect(
      stayReasons({ status: "CHECKED_OUT", checkOutReason: "استقالة" }, true),
    ).toBe("المغادرة: استقالة");
    expect(stayReasons({ status: "CHECKED_OUT" }, true)).toBe("");
  });
});
