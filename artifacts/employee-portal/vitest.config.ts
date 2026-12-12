import { defineConfig } from "vitest/config";

// Unit tests only (node, no browser). Kept apart from vite.config.ts so the
// PWA build plugin is not loaded for tests.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
