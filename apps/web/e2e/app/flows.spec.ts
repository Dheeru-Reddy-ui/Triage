import { expect, test } from "@playwright/test";
import { firstChange, waitForVerdict } from "../helpers";

/** The shell's own flows: the persona switcher, the command palette, shortcuts and the theme. */

test("switching the persona to Sara changes what the demo lets you do", async ({ page }) => {
  // v1's failing step was acting as Sara before the QA approval; approvals arrive in P8, and the switch
  // itself is tested here. As QA, Sara reads the stored review but can't start one.
  await page.goto("/app/changes/K4DK900231?target=K4P");
  const verdict = await waitForVerdict(page);
  const runAgain = page.getByRole("button", { name: /Run again|Reviewing/ });
  await expect(runAgain).toBeVisible();
  await page.getByLabel("Acting as").selectOption("sara");
  await expect(page.getByLabel("Acting as")).toHaveValue("sara");
  await expect(runAgain).toHaveCount(0);
  await expect(verdict.getByRole("status", { name: /Decision: / }).first()).toBeVisible();
  await page.getByLabel("Acting as").selectOption("priya");
  await expect(runAgain).toBeVisible();
});

test("a finding's evidence has a link of its own", async ({ page }) => {
  await page.goto("/app/changes/K4DK900231?target=K4P");
  await waitForVerdict(page);
  await page
    .getByRole("region", { name: "Findings" })
    .getByRole("button", { name: /missing_dependency/ })
    .click();
  await expect(page).toHaveURL(/[?&]finding=gate-0(&|$)/);
  // The link opens the same evidence, and closing it takes the finding out of the address.
  await page.reload();
  const drawer = page.getByRole("dialog", { name: /missing_dependency/ });
  await expect(drawer).toContainText("apply_campaign");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(page).not.toHaveURL(/finding=/);
  // A link to a finding the review doesn't have opens nothing.
  await page.goto("/app/changes/K4DK900231?target=K4P&finding=gate-99");
  await waitForVerdict(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the tour points at each part of the dashboard and ends on the hero change", async ({ page }) => {
  await page.goto("/app?tour=1");
  await expect(page.getByRole("dialog", { name: "What's waiting for production" })).toBeVisible();
  await expect(page.locator("[data-tour-active]")).toHaveAttribute("data-tour", "readiness");
  // Escape ends it.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("[data-tour-active]")).toHaveCount(0);

  await page.goto("/app?tour=1");
  const card = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "End the tour" }) });
  await expect(card).toContainText("1 of");
  const total = Number((await card.textContent())?.match(/1 of (\d+)/)?.[1]);
  expect(total).toBeGreaterThan(1);
  for (let i = 2; i <= total; i++) {
    await card.getByRole("button", { name: "Next" }).click();
    await expect(card).toContainText(`${i} of ${total}`);
  }
  await card.getByRole("button", { name: "Open the hero change" }).click();
  await expect(page).toHaveURL(/\/app\/changes\/K4DK900231\?target=K4P/);
});

test("the command palette finds a change and opens it", async ({ page }) => {
  await page.goto("/app");
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog");
  await expect(palette).toBeVisible();
  await page.keyboard.type("pricing report");
  await expect(palette.getByRole("option", { name: /K4DK900231/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/app\/changes\/K4DK900231/);
});

test("g-prefixed shortcuts move between screens, j and k move through a list", async ({ page }) => {
  await page.goto("/app");
  await expect(page.getByRole("heading", { name: "Ready for K4P?" })).toBeVisible();
  // The heading is in the server's HTML, so it can show before the shortcuts listen: keys pressed
  // then go nowhere, as they would for anyone. Press again until the page answers.
  await expect(async () => {
    await page.keyboard.press("g");
    await page.keyboard.press("c");
    await expect(page).toHaveURL(/\/app\/changes$/, { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await expect(firstChange(page)).toBeVisible();
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("href"));
  expect(focused).toMatch(/^\/app\/changes\/K4DK9\d+/);
  await page.keyboard.press("k");
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
});

test("the theme toggle flips light and dark, and remembers it", async ({ page }) => {
  await page.goto("/app");
  const html = page.locator("html");
  const toggle = page.getByRole("button", { name: /^Theme: / });
  // With nothing chosen the OS setting applies (light here); a press always changes what you see.
  await expect(toggle).toHaveAccessibleName("Theme: light. Switch to dark");
  await toggle.click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(toggle).toHaveAccessibleName("Theme: dark. Switch to light");
  await toggle.click();
  await expect(html).toHaveAttribute("data-theme", "light");
});

test("the change search commits a burst, preserves the URL and clears it", async ({ page }) => {
  await page.goto("/app/changes");
  const search = page.getByRole("searchbox").first();
  await search.pressSequentially("K4DK900231");
  await expect(page).toHaveURL(/q=K4DK900231/);
  await expect(page.getByRole("table").first()).toContainText("K4DK900231");
  await page.reload();
  await expect(search).toHaveValue("K4DK900231");
  await search.fill("K4DK900592");
  await search.press("Enter");
  await expect(page).toHaveURL(/q=K4DK900592/);
  await search.fill("");
  await expect(page).not.toHaveURL(/[?&]q=/);
});
