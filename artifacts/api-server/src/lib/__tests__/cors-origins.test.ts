import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALLOWED_ORIGINS,
  buildOriginChecker,
  parseOriginList,
} from "../cors-origins";

describe("CORS origins", () => {
  const prod = buildOriginChecker({
    production: true,
    extraOrigins: parseOriginList("https://extra.example.org/, ,"),
  });

  it("production keeps every origin the deployed apps use", () => {
    for (const o of [
      "https://housing-housing.vercel.app",
      "https://housing-employee-portal.vercel.app",
      "https://resident.sunrise-resorts.com",
      "https://localhost", // Capacitor Android WebView
      "capacitor://localhost",
      "https://extra.example.org", // from ALLOWED_ORIGINS
    ]) {
      expect(prod(o), o).toBe(true);
    }
    for (const o of DEFAULT_ALLOWED_ORIGINS) expect(prod(o)).toBe(true);
  });

  it("requests without an Origin header pass", () => {
    expect(prod(undefined)).toBe(true);
    expect(prod("")).toBe(true);
  });

  it("production refuses other Vercel projects and local pages", () => {
    for (const o of [
      "https://evil.vercel.app",
      "https://housing-housing-evil.vercel.app",
      "http://localhost:3000",
      "http://localhost",
      "http://127.0.0.1:9000",
      "https://localhost:8443",
      "null",
      "https://housing-housing.vercel.app.evil.com",
    ]) {
      expect(prod(o), o).toBe(false);
    }
  });

  it("development still accepts localhost and *.vercel.app", () => {
    const dev = buildOriginChecker({ production: false });
    expect(dev("http://localhost:9000")).toBe(true);
    expect(dev("http://127.0.0.1:10000")).toBe(true);
    expect(dev("https://preview-123.vercel.app")).toBe(true);
    expect(dev("https://evil.example.com")).toBe(false);
  });
});
