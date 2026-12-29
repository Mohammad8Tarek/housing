import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts"],
    // A plain Node program outside this package; Node loads it as it is.
    server: { deps: { external: [/hr-link-bridge\.cjs$/] } },
  },
});
