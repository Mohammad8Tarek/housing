import { describe, expect, it } from "vitest";
import {
  TICKET_TAB_STATUSES,
  ticketStatusesForFilter,
  ticketTab,
} from "@workspace/report-rows";

// Every status the maintenance table accepts (chk_maintenance_status).
const DB_STATUSES = [
  "open",
  "pending",
  "in_progress",
  "resolved",
  "completed",
  "cancelled",
  "escalated",
  "closed",
];

describe("ticket tabs", () => {
  it("shows an older pending ticket under Open", () => {
    expect(ticketTab("pending")).toBe("open");
    expect(ticketStatusesForFilter("open")).toContain("pending");
  });

  it("finds every status under the tab that counts it", () => {
    for (const status of DB_STATUSES) {
      expect(ticketStatusesForFilter(ticketTab(status))).toContain(status);
    }
    expect(Object.values(TICKET_TAB_STATUSES).flat().sort()).toEqual(
      [...DB_STATUSES].sort(),
    );
  });

  it("expands a list of statuses without repeating any", () => {
    expect(ticketStatusesForFilter("open, in_progress,pending")).toEqual([
      "open",
      "pending",
      "escalated",
      "in_progress",
    ]);
    expect(ticketStatusesForFilter("something_else")).toEqual([
      "something_else",
    ]);
  });
});
