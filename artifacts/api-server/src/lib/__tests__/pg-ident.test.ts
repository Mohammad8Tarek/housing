import { describe, expect, it } from "vitest";
import { safeSchemaName, tenantSchemaName } from "../pg-ident.js";

describe("tenantSchemaName", () => {
  it("uses the stored schema name", () => {
    expect(tenantSchemaName(3, "taal_housing")).toBe("taal_housing");
  });

  it("falls back to prop_<id>, never public, when the name is empty", () => {
    expect(tenantSchemaName(7, null)).toBe("prop_7");
    expect(tenantSchemaName(7, "  ")).toBe("prop_7");
    expect(safeSchemaName(null)).toBe("public");
  });

  it("still refuses an unsafe identifier", () => {
    expect(() => tenantSchemaName(1, "x; drop table y")).toThrow();
  });
});
