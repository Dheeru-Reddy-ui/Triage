import { expect, test } from "@playwright/test";
import { expectAccessible } from "../helpers";

test("compare three sources, protect templates and merge once into a fresh project", async ({ page }) => {
  await page.goto("/app/retrofit");
  await expect(page.getByRole("heading", { name: "Retrofit Studio" })).toBeVisible();
  await page.getByRole("button", { name: /ZR_TEMPLATE/ }).click();
  await expect(page.getByText(/template owner/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Merge into K5D" })).toHaveCount(0);
  const returns = page.getByRole("button", { name: /ZR_RETURNS/ });
  await returns.click();
  const preview = page.getByRole("region", { name: "PROG:ZR_RETURNS" });
  await expect(preview.locator(".monaco-editor")).toHaveCount(3);
  await expect(preview.locator("pre")).toContainText("VALUE 12.");
  await expect(preview.locator("pre")).toContainText("Returns");
  await expectAccessible(page);
  if (!(await returns.innerText()).includes("Merged")) {
    await page.getByRole("button", { name: "Merge into K5D" }).click();
    await expect(returns).toContainText("Merged");
  }
  // A template can't be merged here. Someone deals with it by hand and records that.
  const template = page.getByRole("button", { name: /ZR_TEMPLATE/ });
  if (!(await template.innerText()).includes("Merged")) {
    await template.click();
    await page.getByLabel("What was done").fill("The template owner applied the new rate");
    await expectAccessible(page);
    await page.getByRole("button", { name: "Mark as handled" }).click();
    await expect(template).toContainText("Merged");
  }
  await page.reload();
  await expect(returns).toContainText("Merged");
});
