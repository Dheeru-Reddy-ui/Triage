import { expect, type Page, test } from "@playwright/test";
import { asPersona, cleanCoreReady, expectAccessible, firstChange } from "../helpers";

/**
 * Every screen (plan I.4) through axe, in light and in dark: no serious or critical violation (WCAG 2.2
 * AA). Each waits for the content that shows the screen loaded, not for a timer.
 */
const RELEASE = "/app/releases/next?changes=K4DK900224,K4DK900231,K4DK900240";

const SCREENS: Array<{
  name: string;
  path: string;
  persona?: string;
  ready: (page: Page) => Promise<void>;
}> = [
  {
    name: "dashboard",
    path: "/app",
    ready: (p) => expect(p.getByRole("heading", { name: "Ready for K4P?" })).toBeVisible(),
  },
  {
    name: "changes",
    path: "/app/changes",
    ready: (p) => expect(firstChange(p)).toBeVisible(),
  },
  {
    name: "change",
    path: "/app/changes/K4DK900231?target=K4P",
    ready: (p) => expect(p.getByRole("region", { name: "Verdict" })).toBeVisible(),
  },
  {
    name: "release",
    path: RELEASE,
    ready: (p) => expect(p.getByText("3 transports in 3 steps")).toBeVisible({ timeout: 60_000 }),
  },
  {
    name: "releases",
    path: "/app/releases",
    ready: (p) => expect(p.getByRole("heading", { level: 1 })).toBeVisible(),
  },
  {
    name: "clean core",
    path: "/app/clean-core?system=K4P",
    // The system's code loads once per API start; without SAP's repository the screen says so.
    ready: async (p) => {
      const state = await cleanCoreReady(p);
      await expect(
        p.getByRole("region", {
          name: state === "ok" ? "Packages, worst first" : "The Cloudification Repository isn't loaded",
        }),
      ).toBeVisible({ timeout: 120_000 });
    },
  },
  {
    name: "integration",
    path: "/app/integration?target=K4P",
    ready: (p) => expect(p.getByRole("heading", { name: /SD-1057/ })).toBeVisible(),
  },
  {
    name: "iflow",
    path: "/app/integration/iflows/Pricing_Replication?target=K4P",
    ready: (p) => expect(p.getByRole("region", { name: "Review for K4P" })).toBeVisible(),
  },
  {
    name: "landscape",
    path: "/app/landscape",
    ready: (p) => expect(p.getByRole("heading", { name: "Drift radar" })).toBeVisible(),
  },
  {
    name: "reviews",
    path: "/app/reviews",
    ready: (p) => expect(p.getByRole("heading", { level: 1 })).toBeVisible(),
  },
  {
    name: "evals",
    path: "/app/evals",
    ready: (p) => expect(p.getByRole("heading", { level: 1 })).toBeVisible(),
  },
  {
    name: "audit",
    path: "/app/audit",
    persona: "daniel",
    ready: (p) => expect(p.getByRole("region", { name: "Ask the audit trail" })).toBeVisible(),
  },
  {
    name: "policies",
    path: "/app/policies",
    persona: "kiran",
    ready: (p) => expect(p.locator(".monaco-editor .view-lines").first()).toBeVisible({ timeout: 30_000 }),
  },
  {
    name: "settings",
    path: "/app/settings",
    ready: (p) => expect(p.getByRole("heading", { name: "Integrations" })).toBeVisible(),
  },
];

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });
    for (const s of SCREENS) {
      test(`${s.name} has no serious accessibility violation`, async ({ page }) => {
        if (s.persona) await asPersona(page, s.persona);
        await page.goto(s.path);
        await s.ready(page);
        await expectAccessible(page);
      });
    }
  });
}
