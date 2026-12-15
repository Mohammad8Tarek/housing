import { afterEach, describe, expect, it, vi } from "vitest";
import {
  scrubStoredEmployeeJson,
  scrubWebStorageEmployee,
  storedEmployeeJson,
  storageReplacer,
} from "../stored-employee";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    data,
  };
}

describe("stored employee", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("drops the national ID and keeps everything else", () => {
    const json = storedEmployeeJson({
      id: 7,
      profileId: "E100",
      fullName: "Test Resident",
      nationalId: "00000000000000",
    });
    expect(JSON.parse(json)).toEqual({
      id: 7,
      profileId: "E100",
      fullName: "Test Resident",
    });
  });

  it("drops nested national IDs from the persisted query cache", () => {
    const cache = {
      clientState: {
        queries: [
          { state: { data: { profile: { id: 1, nationalId: "1" } } } },
          { state: { data: { roommates: [{ id: 2, nationalId: "2" }] } } },
        ],
      },
    };
    const out = JSON.stringify(cache, storageReplacer);
    expect(out).not.toContain("nationalId");
    expect(JSON.parse(out).clientState.queries[1].state.data.roommates).toEqual(
      [{ id: 2 }],
    );
  });

  it("rewrites an old stored profile only when it held the national ID", () => {
    expect(
      scrubStoredEmployeeJson(JSON.stringify({ id: 1, nationalId: "1" })),
    ).toBe(JSON.stringify({ id: 1 }));
    expect(scrubStoredEmployeeJson(JSON.stringify({ id: 1 }))).toBeNull();
    expect(scrubStoredEmployeeJson("not json")).toBeNull();
    expect(scrubStoredEmployeeJson(null)).toBeNull();
  });

  it("cleans profiles saved by older versions in web storage", () => {
    const local = memoryStorage({
      portal_employee: JSON.stringify({ id: 3, nationalId: "3" }),
      session_id: "keep-me",
    });
    const session = memoryStorage({
      portal_employee: JSON.stringify({ id: 3, nationalId: "3" }),
    });
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);

    scrubWebStorageEmployee();

    expect(local.getItem("portal_employee")).toBe(JSON.stringify({ id: 3 }));
    expect(session.getItem("portal_employee")).toBe(JSON.stringify({ id: 3 }));
    expect(local.getItem("session_id")).toBe("keep-me");
  });
});
