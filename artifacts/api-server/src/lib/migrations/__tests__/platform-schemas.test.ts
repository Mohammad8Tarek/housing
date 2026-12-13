import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ pool: {} }));

import { PLATFORM_SCHEMAS } from "../index.js";

describe("PLATFORM_SCHEMAS", () => {
  it("keeps Supabase service schemas out of tenant migrations", () => {
    for (const s of [
      "auth",
      "storage",
      "realtime",
      "graphql",
      "graphql_public",
      "vault",
      "extensions",
    ]) {
      expect(PLATFORM_SCHEMAS).toContain(s);
    }
  });

  it("never excludes the app's own schemas", () => {
    for (const s of ["public", "taal_housing", "el_waha_new", "test"]) {
      expect(PLATFORM_SCHEMAS).not.toContain(s);
    }
  });
});
