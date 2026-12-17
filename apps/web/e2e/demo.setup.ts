import { existsSync } from "node:fs";
import { expect, test as setup } from "@playwright/test";
import { DEMO_STATE } from "../playwright.config";

/**
 * One demo visitor for the screen tests: "Try the live demo" from the landing page, then the tour. A
 * demo lasts 24 hours, so a visitor saved by an earlier run is reused while it does: sign-ups as a
 * visitor are rate-limited per address.
 */
setup("start a demo", async ({ page, browser }) => {
  if (existsSync(DEMO_STATE)) {
    const ctx = await browser.newContext({
      storageState: DEMO_STATE,
      baseURL: setup.info().project.use.baseURL,
    });
    const me = await ctx.request.get("/v1/me");
    const reuse =
      me.ok() && ((await me.json()) as { workspace?: { demo?: boolean } }).workspace?.demo === true;
    await ctx.close();
    if (reuse) return;
  }
  await page.goto("/");
  await page.getByRole("link", { name: "Try the live demo" }).click();
  await expect(page).toHaveURL(/\/app\?tour=1/, { timeout: 60_000 });
  const tour = page.getByRole("dialog", { name: "What's waiting for production" });
  await expect(tour).toBeVisible();
  await tour.getByRole("button", { name: "End the tour" }).click();
  await page.context().storageState({ path: DEMO_STATE });
});
