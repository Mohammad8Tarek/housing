import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {}, usersTable: {} }));

const { filterSensitive, maskSensitiveDeep, maskSensitiveFor } =
  await import("../sensitive-fields");

const user = (permissions: string[]) => ({
  authUser: {
    id: 1,
    username: "u",
    roles: ["manager"],
    permissions,
    deniedPermissions: [],
    propertyIds: [1],
    isSystemAdmin: false,
  },
});

const row = {
  name: "A",
  nationalId: "N",
  phone: "P",
  address: "",
  profile: { phone: "P", nationalId: "N" },
  guestIdCardNumber: "G",
  createdAt: new Date(0),
};

describe("sensitive field masking", () => {
  it("masks top-level fields without profiles.view_sensitive", () => {
    const [out] = filterSensitive([row], user(["profiles.view"]));
    expect(out.nationalId).toBe("***");
    expect(out.phone).toBe("***");
    expect(out.address).toBe(""); // empty stays empty
    expect(out.name).toBe("A");
  });

  it("returns data unchanged with profiles.view_sensitive", () => {
    const req = user(["profiles.view", "profiles.view_sensitive"]);
    expect(filterSensitive([row], req)[0]).toBe(row);
    expect(maskSensitiveFor(req, row)).toBe(row);
  });

  it("masks nested profile objects and guest identifiers", () => {
    const out = maskSensitiveDeep(row);
    expect(out.profile).toEqual({ phone: "***", nationalId: "***" });
    expect(out.guestIdCardNumber).toBe("***");
    expect(out.createdAt).toBe(row.createdAt);
  });
});
