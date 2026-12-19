import { expect, test } from "@playwright/test";
import { cleanCoreReady } from "../helpers";

/**
 * The clean-core advisor (plan P10): the BSEG story from the demo script, the level chips on the
 * changes list and the clean-core screen. The levels come from SAP's Cloudification Repository,
 * which `pnpm ingest` builds; without it these tests skip.
 */

const LOADING = 120_000;

test.beforeEach(async ({ page }) => {
  test.skip(
    (await cleanCoreReady(page)) === "no_catalog",
    "SAP's Cloudification Repository isn't loaded: run pnpm ingest",
  );
});

test("a report reading BSEG gets its successor view and a patch abaplint checked", async ({ page }) => {
  await page.goto("/app/changes/K4DK900592?target=K4P");
  const panel = page.getByRole("region", { name: "Clean core", exact: true });
  const posting = panel.getByRole("region", { name: "PROG:ZR_FI_POSTING clean core" });
  await expect(posting).toContainText("BSEG", { timeout: LOADING });
  await expect(posting).toContainText(/I_OPERATIONALACCTGDOCITEM/i);
  await expect(panel).toContainText("Clean core level C");

  await panel.getByRole("button", { name: "Suggest a fix" }).click();
  await expect(panel.getByText("Checked with abaplint in K4P: no new findings")).toBeVisible({
    timeout: 60_000,
  });
  // The rewrite reads the successor view and keeps each column's old name.
  await expect(panel).toContainText("FROM i_operationalacctgdocitem");
  await expect(panel).toContainText("CompanyCode AS bukrs");
});

test("the changes list shows each change's clean-core level", async ({ page }) => {
  await page.goto("/app/changes?q=K4DK900592");
  const row = page.getByRole("row").filter({ has: page.getByRole("link", { name: "K4DK900592" }) });
  // Visible at the test's 1,280 px, not only in the accessibility tree.
  await expect(
    row.getByRole("cell").filter({ hasText: "Clean core level C: internal SAP objects" }),
  ).toBeVisible({ timeout: LOADING });
});

test("the clean-core screen ranks packages worst first and opens one to its objects", async ({ page }) => {
  await page.goto("/app/clean-core?system=K4P");
  const packages = page.getByRole("region", { name: "Packages, worst first" });
  const first = packages.getByRole("button", { expanded: false }).first();
  await expect(first).toBeVisible({ timeout: LOADING });
  const name = (await first.textContent())?.trim() ?? "";
  await first.click();
  await expect(packages.getByRole("button", { name, expanded: true })).toBeVisible();
  const sarif = packages.getByRole("link", { name: `SARIF for ${name}` });
  await expect(sarif).toHaveAttribute(
    "href",
    new RegExp(`/v1/packages/${name}/clean-core\\?system=K4P&format=sarif`),
  );
  // The export is SARIF 2.1.0 that code-scanning tools read.
  const r = await page.request.get((await sarif.getAttribute("href")) ?? "");
  expect(r.headers()["content-type"]).toContain("application/sarif+json");
  const doc = (await r.json()) as { version: string; runs: Array<{ tool: { driver: { name: string } } }> };
  expect(doc.version).toBe("2.1.0");
  expect(doc.runs[0]?.tool.driver.name).toBe("TRiage clean core");
});
