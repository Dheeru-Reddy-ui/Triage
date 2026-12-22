import { expect, test } from "@playwright/test";
import { expectAccessible } from "../helpers";

test("executive metrics, calendar and hourly radar", async ({ page }) => {
  await page.goto("/app");
  await expect(page.getByRole("table", { name: "Delivery by system and team" })).toContainText("K4P");
  const calendar = page.locator("#change-calendar");
  const first = calendar.getByRole("button").first();
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#weekly-digest")).toContainText("non-demo");
  await expectAccessible(page, "#executive, #change-calendar, #weekly-digest");
  await page.goto("/app/landscape");
  const scan = page.locator("#scheduled-drift");
  await scan
    .getByText(/K4Q vs K4P/)
    .first()
    .click();
  await expect(scan.getByText(/customizing differences/).first()).toBeVisible();
  await expect(scan.getByText(/K4Q vs K5D.*N vs N\+1/)).toBeVisible();
  await expectAccessible(page, "#scheduled-drift");
});
