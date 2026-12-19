import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

/** WCAG 2.2 AA (plan I.1): every rule axe has for levels A and AA. */
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** Runs axe and fails on any serious or critical violation, listing each with where it is. */
export async function expectAccessible(page: Page, include?: string) {
  let builder = new AxeBuilder({ page }).withTags(TAGS);
  if (include) builder = builder.include(include);
  const { violations } = await builder.analyze();
  const bad = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  const report = bad.map(
    (v) =>
      `${v.impact} ${v.id}: ${v.help}\n  ${v.nodes
        .map(
          (n) =>
            `${n.target.join(" ")}: ${(n.failureSummary ?? "").split("\n").slice(1, 3).join(" ").trim()}`,
        )
        .join("\n  ")}`,
  );
  expect(report, `axe on ${page.url()}`).toEqual([]);
  return violations.length;
}

/** Presses Tab until `target` has focus: the keyboard-only way to reach a control. */
export async function tabTo(page: Page, target: Locator, max = 80) {
  const handle = await target.elementHandle();
  if (!handle) throw new Error("tabTo: the target is not on the page");
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    if (await handle.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`tabTo: no focus after ${max} presses of Tab`);
}

/** Waits for the review stream to finish: the verdict stops being busy and the decision shows. */
export async function waitForVerdict(page: Page) {
  const verdict = page.getByRole("region", { name: "Verdict" });
  await expect(verdict).not.toHaveAttribute("aria-busy", "true", { timeout: 90_000 });
  await expect(verdict.getByRole("status", { name: /Decision: / }).first()).toBeVisible();
  return verdict;
}

/** Acts as one of the demo's personas from the first page this context opens (the switcher's cookie). */
export async function asPersona(page: Page, persona: string) {
  await page
    .context()
    .addCookies([{ name: "triage_persona", value: persona, domain: "localhost", path: "/" }]);
}
