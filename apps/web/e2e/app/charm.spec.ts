import { expect, test } from "@playwright/test";
import { expectAccessible } from "../helpers";

test("ChaRM columns can be mapped, previewed and committed", async ({ page }) => {
  await page.goto("/app/settings/charm");
  await page.getByLabel("Acting as").selectOption("priya");
  await page.getByLabel("ChaRM export").setInputFiles({
    name: "transport.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("TRKORR,AS4USER,AS4TEXT,Document\nK4DK998855,PRIYA,Imported tax change,FI-101\n"),
  });
  await page.getByRole("button", { name: "Preview mapping" }).click();
  await page.getByRole("combobox", { name: "ticket", exact: true }).selectOption("Document");
  await page.getByRole("button", { name: "Preview mapping" }).click();
  await expect(page.getByText("Ready", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Import 1 records" }).click();
  await expect(page.getByText(/K4DK998855 · Imported tax change/)).toBeVisible();
});
