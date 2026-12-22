import { expect, test } from "@playwright/test";
import { asPersona, cleanCoreReady, clearParameters, firstChange, waitForVerdict } from "../helpers";

/**
 * Visual snapshots of the screens in light and dark (plan P7). What changes from run to run (times,
 * dates, durations) is masked, so a diff means the layout or the colours changed.
 */
for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test("landing", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page).toHaveScreenshot(`landing-${scheme}.png`, {
        fullPage: true,
        mask: [page.getByRole("region", { name: "Service status" })],
      });
    });

    test("dashboard", async ({ page }) => {
      await page.goto("/app");
      await expect(page.getByRole("heading", { name: "Ready for K4P?" })).toBeVisible();
      await expect(page).toHaveScreenshot(`dashboard-${scheme}.png`, {
        mask: [page.locator("time"), page.locator("[data-tour='readiness'] ol, [data-tour='readiness'] ul")],
      });
    });

    test("change review", async ({ page }) => {
      // The first visit runs the review; later ones open the stored one.
      await page.goto("/app/changes/K4DK900231?target=K4P");
      await waitForVerdict(page);
      // A freshly streamed trace and a stored trace have different heights.
      await expect(page.getByRole("link", { name: "Export evidence pack" })).toBeVisible();
      await page.goto("/app/changes/K4DK900231?target=K4P");
      await waitForVerdict(page);
      await expect(page.getByText("Stored review", { exact: true })).toBeVisible();
      await expect(page).toHaveScreenshot(`change-${scheme}.png`, {
        mask: [page.getByRole("region", { name: "Live trace" }), page.locator("time")],
      });
    });

    test("change review with a finding's evidence open", async ({ page }) => {
      // The selected finding is in the URL, so this link opens its evidence.
      await page.goto("/app/changes/K4DK900231?target=K4P&finding=gate-0");
      await expect(page.getByRole("dialog", { name: /missing_dependency/ })).toBeVisible();
      await expect(page).toHaveScreenshot(`change-evidence-${scheme}.png`, {
        mask: [page.getByRole("region", { name: "Live trace" }), page.locator("time")],
      });
    });

    test("changes", async ({ page }) => {
      await page.goto("/app/changes");
      await expect(firstChange(page)).toBeVisible();
      // The rows' clean-core levels arrive after the rows (K4P's code loads first on a fresh API).
      await expect(page.getByText("Clean core being rated")).toHaveCount(0, { timeout: 120_000 });
      await expect(page).toHaveScreenshot(`changes-${scheme}.png`, { mask: [page.locator("time")] });
    });

    test("release", async ({ page }) => {
      await page.goto("/app/releases/next?changes=K4DK900224,K4DK900231,K4DK900240");
      // A freshly started API loads K4P's code first (about a minute) before it plans.
      await expect(page.getByText("3 transports in 3 steps")).toBeVisible({ timeout: 120_000 });
      await expect(page.locator(".react-flow__node").first()).toBeVisible();
      await expect(page).toHaveScreenshot(`release-${scheme}.png`, { mask: [page.locator("time")] });
    });

    test("evals", async ({ page }) => {
      await page.goto("/app/evals");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page).toHaveScreenshot(`evals-${scheme}.png`, { mask: [page.locator("time")] });
    });

    test("settings", async ({ page }) => {
      await page.goto("/app/settings");
      await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible();
      // Today's AI runs change with the tests that ran before; the meter and its count are masked.
      await expect(page).toHaveScreenshot(`settings-${scheme}.png`, {
        mask: [
          page.locator("time"),
          page.getByRole("meter"),
          page.getByText(/\d+ of \d+ used|used, no limit/),
        ],
      });
    });

    test("audit copilot", async ({ page }) => {
      // The trail itself grows with every run; the copilot's panel before a question doesn't.
      await asPersona(page, "daniel");
      await page.goto("/app/audit");
      const copilot = page.getByRole("region", { name: "Ask the audit trail" });
      await expect(copilot.getByRole("button", { name: "What happened in the last 7 days?" })).toBeVisible();
      await expect(copilot).toHaveScreenshot(`audit-copilot-${scheme}.png`);
    });

    test("policy editor", async ({ page }) => {
      // A control the runs never change, as shipped, in the editor.
      await asPersona(page, "kiran");
      await page.goto("/app/policies");
      await page
        .getByRole("navigation", { name: "Policy files" })
        .getByRole("button", { name: /^controls\/freeze\.rego\b/ })
        .click();
      const editor = page.getByRole("region", { name: "triage/controls/freeze.rego" });
      await expect(editor.locator(".monaco-editor .view-lines")).toContainText(
        "package triage.controls.freeze",
        {
          timeout: 30_000,
        },
      );
      // Monaco shows its scrollbar and folding marks while the pointer rests on it: move it off.
      await page.mouse.move(0, 0);
      await expect(editor.locator(".monaco-scrollable-element > .scrollbar.vertical.visible")).toHaveCount(0);
      await expect(editor).toHaveScreenshot(`policy-editor-${scheme}.png`);
    });

    test("landscape", async ({ page }) => {
      await page.goto("/app/landscape");
      await expect(page.getByRole("heading", { name: "Drift radar" })).toBeVisible();
      await expect(page.locator(".react-flow__node").first()).toBeVisible();
      await expect(page).toHaveScreenshot(`landscape-${scheme}.png`, { mask: [page.locator("time")] });
    });

    test("integration", async ({ page }) => {
      await page.goto("/app/integration?target=K4P");
      await expect(page.getByRole("heading", { name: /SD-1057/ })).toBeVisible();
      await expect(page).toHaveScreenshot(`integration-${scheme}.png`, {
        fullPage: true,
        mask: [page.locator("time")],
      });
    });

    test("iflow", async ({ page }) => {
      // As the tenant holds the values: the two CPI findings of the demo story.
      await page.goto("/app/integration?target=K4P");
      await clearParameters(page, "Pricing_Replication", "K4P", ["PricingEndpoint", "EnablePayloadLogging"]);
      await page.goto("/app/integration/iflows/Pricing_Replication?target=K4P");
      await expect(page.getByRole("status", { name: "Decision: Block" })).toBeVisible();
      await expect(page).toHaveScreenshot(`iflow-${scheme}.png`, {
        fullPage: true,
        mask: [page.locator("time")],
      });
    });

    test("clean core", async ({ page }) => {
      test.skip(
        (await cleanCoreReady(page)) === "no_catalog",
        "SAP's Cloudification Repository isn't loaded",
      );
      await page.goto("/app/clean-core?system=K4P");
      const packages = page.getByRole("region", { name: "Packages, worst first" });
      await expect(packages.getByRole("button").first()).toBeVisible({ timeout: 120_000 });
      // The trend's state depends on how far grading the history has got since the API started.
      await expect(page).toHaveScreenshot(`clean-core-${scheme}.png`, {
        mask: [page.getByRole("region", { name: "Trend" }), page.locator("time")],
      });
    });
  });
}
