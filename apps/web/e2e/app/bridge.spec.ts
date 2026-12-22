import { expect, test } from "@playwright/test";
import { expectAccessible } from "../helpers";

test("live set stays empty in an unconnected workspace", async ({ page }) => {
  await page.goto("/app/evals#bridge");
  await expect(page.locator("#bridge")).toContainText("No live results yet");
  await expectAccessible(page, "#bridge");
  await page.goto("/app/settings");
  await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Enroll agent" })).toHaveCount(0);
});

test("bridge evidence shows both baselines and distinguishes late cases", async ({ page }) => {
  const date = "2026-12-01T00:00:00Z";
  const results = Array.from({ length: 20 }, (_, i) => ({
    transport: "D01K" + (900000 + i),
    expected: "PASS",
    actual: i ? "PASS" : "WARN",
    ms: i ? 10000 : 61000,
  }));
  await page.route("**/v1/bridge", (route) =>
    route.fulfill({
      json: {
        agents: [{ system: "D01", id: "agent", package: "ZTEAM", results, lastSeen: date }],
        recent: [
          {
            id: "run",
            transport: "D01K900000",
            qa: "qa",
            prod: "prod",
            verdict: "WARN",
            completedAt: date,
            checks: { qaSnapshot: date, prodSnapshot: date, tests: 2, alerts: 0, atc: 1, critical: 0 },
          },
        ],
      },
    }),
  );
  await page.route("**/v1/reviews/qa", (route) =>
    route.fulfill({
      json: {
        change: "D01K900000",
        target: "SHADOW_QA",
        decision: "WARN",
        basis: "ATC",
        gate: { findings: [] },
        diffs: [{ object: "PROG:ZAPP", lines: [{ op: "+", text: "WRITE 2." }] }],
      },
    }),
  );
  await page.goto("/app/evals#bridge");
  const panel = page.locator("#bridge");
  await panel.getByText(/19 exact matches/).click();
  await expect(panel.getByText(/19 under 60 s from SAP edit/)).toBeVisible();
  await expect(panel.getByText(/61000 ms/)).toBeVisible();
  await panel.getByRole("button", { name: /QA snapshot/ }).click();
  await panel.getByText("PROG:ZAPP").click();
  await expect(panel.getByText("+ WRITE 2.")).toBeVisible();
  await expect(panel.getByRole("button", { name: /Production snapshot/ })).toBeVisible();
  await expectAccessible(page, "#bridge");
});
