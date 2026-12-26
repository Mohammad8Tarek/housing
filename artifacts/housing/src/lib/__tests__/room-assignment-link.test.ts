import { describe, expect, it } from "vitest";
import { profileIdFromLink, roomAssignmentPath } from "../room-assignment-link";

const search = (path: string) => path.slice(path.indexOf("?"));

describe("room assignment link", () => {
  it("opens with the person of the profile it was pressed on", () => {
    const path = roomAssignmentPath({ profileId: 260 });
    expect(path).toBe("/accommodation/room-assignment?profile=260");
    expect(profileIdFromLink(search(path))).toBe(260);
  });

  it("carries the matched bed from the waiting list", () => {
    expect(roomAssignmentPath({ profileId: 7, roomId: 12, bed: 2 })).toBe(
      "/accommodation/room-assignment?profile=7&roomId=12&bed=2",
    );
  });

  it("picks nobody when opened without a person", () => {
    expect(profileIdFromLink("")).toBeNull();
    expect(profileIdFromLink("?profile=abc")).toBeNull();
  });
});
