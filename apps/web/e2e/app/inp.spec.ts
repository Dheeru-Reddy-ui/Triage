import { type CDPSession, expect, type Page, test } from "@playwright/test";
import { firstChange } from "../helpers";

/**
 * Interaction latency (plan I.1: INP at most 200 ms), measured as the browser reports it: Event Timing
 * entries of real interactions, with the CPU slowed four times (Lighthouse's mobile setting). With
 * fewer than 50 interactions a page's INP is its slowest one.
 */
const BUDGET_MS = 200;

interface Interaction {
  /** The event and its target, e.g. "click on span". */
  name: string;
  duration: number;
  /** Waiting for the main thread, then running handlers: the rest of `duration` is rendering. */
  input: number;
  handlers: number;
}

async function observe(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __events: Interaction[] };
    w.__events = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceEventTiming[])
        if (e.interactionId)
          w.__events.push({
            name: `${e.name} on ${(e.target as Element | null)?.tagName?.toLowerCase() ?? "a removed element"}`,
            duration: e.duration,
            input: Math.round(e.processingStart - e.startTime),
            handlers: Math.round(e.processingEnd - e.processingStart),
          });
    }).observe({ type: "event", buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
  });
}

async function slowest(page: Page): Promise<Interaction> {
  // Event Timing reports an interaction after its next paint.
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    const w = window as unknown as { __events: Interaction[] };
    return w.__events.reduce((a, e) => (e.duration > a.duration ? e : a), {
      name: "none",
      duration: 0,
      input: 0,
      handlers: 0,
    });
  });
}

async function throttle(cdp: CDPSession, rate: number) {
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
}

/**
 * Waits for the frame after an interaction. Playwright finds the next element by running a query in
 * the page, which the browser counts against the interaction still waiting for its paint: up to
 * 130 ms on a CPU four times slower, work no visitor's page does.
 */
async function painted(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0))));
}

test("interactions answer within 200 ms on a CPU four times slower", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  const worst: Array<Interaction & { where: string }> = [];

  // The changes list: some 5,100 rows, filtered as you type, and moved through with j and k.
  await page.goto("/app/changes");
  await expect(firstChange(page)).toBeVisible();
  await observe(page);
  await throttle(cdp, 4);
  const search = page.getByRole("searchbox").first();
  await search.click();
  await painted(page);
  await search.pressSequentially("pricing", { delay: 120 });
  await page.keyboard.press("Escape");
  await painted(page);
  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await painted(page);
  await page.keyboard.press("j");
  await painted(page);
  await page.keyboard.press("j");
  await painted(page);
  await page.keyboard.press("Control+k");
  await painted(page);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await painted(page);
  const theme = page.getByRole("button", { name: /^Theme: / });
  await theme.click();
  await painted(page);
  await theme.click();
  await painted(page);
  await throttle(cdp, 1);
  worst.push({ where: "changes", ...(await slowest(page)) });

  // The review: open a finding's evidence and close it.
  await page.goto("/app/changes/K4DK900231?target=K4P");
  const findings = page.getByRole("region", { name: "Findings" });
  await expect(findings.getByRole("button", { name: /missing_dependency/ })).toBeVisible({ timeout: 60_000 });
  await observe(page);
  await throttle(cdp, 4);
  await findings.getByRole("button", { name: /missing_dependency/ }).click();
  await painted(page);
  await expect(page.getByRole("dialog", { name: /missing_dependency/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await painted(page);
  await findings.getByRole("button", { name: /prompt_injection/ }).click();
  await painted(page);
  await page.keyboard.press("Escape");
  await painted(page);
  await throttle(cdp, 1);
  worst.push({ where: "review", ...(await slowest(page)) });

  const report = (w: Interaction & { where: string }) =>
    `${w.where}: slowest ${w.name} ${w.duration} ms (input ${w.input} ms, handlers ${w.handlers} ms)`;
  console.log(worst.map(report).join("\n"));
  for (const w of worst) expect(w.duration, report(w)).toBeLessThanOrEqual(BUDGET_MS);
});
