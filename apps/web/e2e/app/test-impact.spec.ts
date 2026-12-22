import { expect, test } from "@playwright/test";

test("trace the pricing suite, download a skeleton and generate CPI cases", async ({ page }) => {
  await page.goto("/app/changes/K4DK900224?target=K4P");
  const panel = page.getByRole("region", { name: "Test impact" });
  await expect(panel).toContainText(/Run 4 of \d+ tests for K4P/, { timeout: 90000 });
  await expect(panel).toContainText("CLAS:ZCL_SD_PRICING → PROG:ZR_SD_PRICING → TRAN:ZSD_PRICING");
  await panel.getByText(/ABAP Unit · ZCL_SD_PRICING=>APPLY_CAMPAIGN/).click();
  await expect(panel).toContainText("Syntax checked");
  const scaffold = page.waitForEvent("download");
  await panel.getByText("Download skeleton").click();
  expect((await scaffold).suggestedFilename()).toBe("testclasses.abap");
  await page.goto("/app/changes/com.kestrel.pricing?target=K4P");
  await panel.getByText(/Generate regression cases for/).click();
  const samples = [
    { request: { method: "POST", path: "/prices", body: "{}" }, response: { status: 201, body: "OK" } },
  ];
  await panel.getByLabel("Recorded samples (JSON)").setInputFiles({
    name: "recordings.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(samples)),
  });
  const file = page.waitForEvent("download");
  await panel.getByText("Download regression cases").click();
  expect((await file).suggestedFilename()).toBe("cpi-regression.json");
});
