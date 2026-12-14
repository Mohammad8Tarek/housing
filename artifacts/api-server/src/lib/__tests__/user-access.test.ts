import { describe, expect, it } from "vitest";
import {
  canActOnUser,
  changedAccessFields,
  relaxedAccess,
  scopesWithinActor,
} from "../user-access";

const me = {
  id: 7,
  roles: ["manager"],
  propertyIds: [1],
  permissions: ["users.view", "users.manage_permissions"],
  deniedPermissions: ["reports.export"],
  permissionScopes: { "users.view": [1] },
  status: "ACTIVE",
};

describe("changedAccessFields", () => {
  it("ignores fields resent unchanged (order / case / spelling)", () => {
    expect(
      changedAccessFields(me, {
        roles: ["Manager"],
        permissions: ["users.manage_permissions", "users.view"],
        deniedPermissions: ["reports.export"],
        permissionScopes: { "USERS.VIEW": [1, 1] },
        propertyIds: [1],
        status: "active",
      }),
    ).toEqual([]);
  });

  it("reports real changes to access fields", () => {
    expect(
      changedAccessFields(me, {
        deniedPermissions: [],
        permissionScopes: {},
        propertyIds: [1, 2],
        status: "INACTIVE",
      }),
    ).toEqual([
      "deniedPermissions",
      "permissionScopes",
      "propertyIds",
      "status",
    ]);
  });
});

describe("relaxedAccess", () => {
  it("treats removing a deny as granting it", () => {
    expect(relaxedAccess(me, { deniedPermissions: [] }).permissions).toEqual([
      "reports.export",
    ]);
    // Same deny in the other spelling is not a removal.
    expect(
      relaxedAccess(me, { deniedPermissions: ["reports:export"] }).permissions,
    ).toEqual([]);
  });

  it("treats widening or dropping a scope as granting", () => {
    expect(
      relaxedAccess(me, { permissionScopes: { "users.view": [1, 3] } }),
    ).toEqual({
      permissions: ["users.view"],
      properties: [3],
      scopes: [{ key: "users.view", ids: [1, 3] }],
    });
    expect(relaxedAccess(me, { permissionScopes: {} }).scopes).toEqual([
      { key: "users.view", ids: null },
    ]);
    // Narrowing or adding a new restriction is not a grant.
    expect(
      relaxedAccess(
        { permissionScopes: { "users.view": [1, 3] } },
        { permissionScopes: { "users.view": [1], "rooms.edit": [1] } },
      ).permissions,
    ).toEqual([]);
  });

  it("keeps widened scopes inside the actor's own scope", () => {
    expect(
      scopesWithinActor({ "users.view": [1, 3] }, [
        { key: "users.view", ids: [3] },
      ]),
    ).toBe(true);
    expect(
      scopesWithinActor({ "users.view": [1] }, [
        { key: "users.view", ids: null },
      ]),
    ).toBe(false);
    expect(scopesWithinActor({}, [{ key: "users.view", ids: null }])).toBe(
      true,
    );
  });
});

describe("canActOnUser", () => {
  it("still lets users act on themselves (profile edits)", () => {
    expect(canActOnUser(me, { id: 7, roles: ["manager"] }, "manage")).toBe(
      true,
    );
  });
});
