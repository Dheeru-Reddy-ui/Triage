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

/**
 * The changes list's first row. The list renders only the rows near the screen, so a particular change
 * shows only when it is among the newest: wait for this to know the list is in.
 */
export function firstChange(page: Page): Locator {
  return page
    .getByRole("table", { name: /^Changes, reviewed against/ })
    .getByRole("link", { name: /^K4DK9\d+$/ })
    .first();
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

/**
 * Waits until the API has loaded K4P's code for the clean-core advisor (a freshly started API takes
 * about a minute and answers 503 "loading" meanwhile). Says "no_catalog" when SAP's Cloudification
 * Repository isn't built (`pnpm ingest`), for the test to skip.
 */
export async function cleanCoreReady(page: Page): Promise<"ok" | "no_catalog"> {
  let state = "";
  await expect
    .poll(
      async () => {
        const r = await page.request.get("/v1/clean-core/changes?target=K4P&ids=K4DK900592");
        if (r.status() !== 503) state = r.ok() ? "ok" : `http ${r.status()}`;
        else state = ((await r.json().catch(() => ({}))) as { code?: string }).code ?? "unavailable";
        return state;
      },
      { timeout: 180_000, intervals: [2_000] },
    )
    .not.toBe("loading");
  if (state !== "ok" && state !== "no_catalog") throw new Error(`clean core answered ${state}`);
  return state;
}

/**
 * Takes the parameter manager's values for one iFlow and stage back to the tenant's, from inside the
 * app (a same-origin fetch, as the screen's own buttons do). The page must be on the app.
 */
export async function clearParameters(page: Page, iflow: string, system: string, keys: string[]) {
  await page.evaluate(
    async (a) => {
      for (const key of a.keys) {
        const r = await fetch(`/v1/integration/iflows/${encodeURIComponent(a.iflow)}/parameters`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ system: a.system, key, value: null }),
        });
        if (!r.ok) throw new Error(`clearing ${key} for ${a.system}: ${r.status}`);
      }
    },
    { iflow, system, keys },
  );
}
