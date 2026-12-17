import { defineConfig } from "vitest/config";

// Unit tests only. The specs in e2e/ are Playwright's (`pnpm e2e`), against a running build.
export default defineConfig({
  test: { include: ["{app,components,lib}/**/*.test.{ts,tsx}", "test/**/*.test.{ts,tsx}"] },
});
