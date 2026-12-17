import { expect, test } from "@playwright/test";
import { waitForVerdict } from "../helpers";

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
      await expect(page.getByRole("link", { name: "K4DK900231" }).first()).toBeVisible();
      await expect(page).toHaveScreenshot(`changes-${scheme}.png`, { mask: [page.locator("time")] });
    });

    test("release", async ({ page }) => {
      await page.goto("/app/releases/next?changes=K4DK900224,K4DK900231,K4DK900240");
      await expect(page.getByText("3 transports in 3 steps")).toBeVisible();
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

    test("landscape", async ({ page }) => {
      await page.goto("/app/landscape");
      await expect(page.getByRole("heading", { name: "Drift radar" })).toBeVisible();
      await expect(page.locator(".react-flow__node").first()).toBeVisible();
      await expect(page).toHaveScreenshot(`landscape-${scheme}.png`, { mask: [page.locator("time")] });
    });
  });
}
