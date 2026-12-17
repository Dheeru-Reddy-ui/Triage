import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests (plan P7): the golden path with a mouse and with the keyboard only, every screen
 * through axe in light and dark, visual snapshots, and axe over every Storybook story. They drive the
 * Google Chrome already on the machine (channel "chrome"): no browser download.
 *
 * Servers: the API with the stand-in models and the production build of this app (`pnpm build` first),
 * started here unless already running, and the built Storybook (`pnpm --filter @triage/ui
 * build-storybook` first).
 */
const WEB = process.env.TRIAGE_PUBLIC_URL ?? "http://localhost:3040";
const STORYBOOK = "http://127.0.0.1:6041";

export const DEMO_STATE = "e2e/.auth/demo.json";

export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  // One at a time: a system's first review parses its code, and each demo visitor has 3 live runs a day.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 120_000,
  expect: {
    timeout: 20_000,
    toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: "disabled", caret: "hide" },
  },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    ...devices["Desktop Chrome"],
    channel: "chrome",
    baseURL: WEB,
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
  },
  projects: [
    { name: "golden", testMatch: /golden\.spec\.ts/ },
    { name: "setup", testMatch: /demo\.setup\.ts/ },
    {
      name: "app",
      testMatch: /app\/.*\.spec\.ts/,
      dependencies: ["setup"],
      use: { storageState: DEMO_STATE },
    },
    { name: "storybook", testMatch: /storybook\.spec\.ts/, use: { baseURL: STORYBOOK } },
  ],
  webServer: [
    {
      command: "pnpm --filter @triage/api dev",
      url: "http://localhost:8040/healthz",
      env: { TRIAGE_AI_STANDIN: "1" },
      reuseExistingServer: true,
      timeout: 180_000,
    },
    {
      command: "pnpm start",
      url: WEB,
      reuseExistingServer: true,
      timeout: 120_000,
    },
    {
      command: "node ../../packages/ui/scripts/serve-static.mjs ../../packages/ui/storybook-static 6041",
      url: `${STORYBOOK}/index.json`,
      reuseExistingServer: true,
    },
  ],
});
