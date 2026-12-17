/**
 * Lighthouse on the landing page and the dashboard (plan P7, budgets from I.1): performance,
 * accessibility and best practices at 90 or more, LCP at most 2 s, and at most 200 KB of gzipped
 * JavaScript for the app shell. Mobile (Lighthouse's default, throttled) and desktop.
 *
 * Runs the Google Chrome installed on the machine, with a temporary profile (no browser download),
 * against the production build: `pnpm build`, then `pnpm start` with the API running. The dashboard is
 * measured as the demo visitor the e2e setup saved (e2e/.auth/demo.json). A lab run has no
 * interactions, so INP (at most 200 ms) is measured by the e2e suite (e2e/app/inp.spec.ts) from real
 * ones; Total Blocking Time is reported here for reference.
 *
 * One run varies by several points on the same machine, so each page and form runs three times and the
 * median run (by performance score) is the result, as Lighthouse's documentation recommends; the
 * spread is reported with it, and so is the machine's benchmark index (Lighthouse calibrates its 4x
 * mobile CPU slowdown for a desktop-class machine, 1000 or more).
 *
 *   node scripts/lighthouse.mjs            # writes .lighthouse/summary.json, exits 1 over budget
 *   LIGHTHOUSE_RUNS=5 node scripts/lighthouse.mjs
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import lighthouse from "lighthouse";
import desktop from "lighthouse/core/config/desktop-config.js";

const BASE = process.env.TRIAGE_PUBLIC_URL ?? "http://localhost:3040";
const STATE = "e2e/.auth/demo.json";
const BUDGET = { score: 0.9, lcpMs: 2000, shellJsKb: 200 };
const RUNS = Number(process.env.LIGHTHOUSE_RUNS ?? 3);
const PAGES = [
  { name: "landing", path: "/", signedIn: false },
  { name: "dashboard", path: "/app", signedIn: true },
];

function demoCookie() {
  if (!existsSync(STATE)) throw new Error(`no demo visitor at ${STATE}: run the e2e setup first`);
  const { cookies } = JSON.parse(readFileSync(STATE, "utf8"));
  const host = new URL(BASE).hostname;
  return cookies
    .filter((c) => c.domain === host || c.domain === `.${host}`)
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
}

// chrome-launcher comes with Lighthouse: resolve it from there rather than adding a dependency.
const fromLighthouse = createRequire(fileURLToPath(import.meta.resolve("lighthouse")));
const { launch } = await import(pathToFileURL(fromLighthouse.resolve("chrome-launcher")).href);

const cookie = demoCookie();
const chrome = await launch({
  chromeFlags: ["--headless=new", "--no-first-run", "--no-default-browser-check"],
});
const results = [];
try {
  for (const page of PAGES) {
    for (const form of ["mobile", "desktop"]) {
      const runs = [];
      for (let i = 0; i < RUNS; i++) runs.push(await measure(page, form));
      runs.sort((a, b) => a.performance - b.performance);
      const median = runs[Math.floor(runs.length / 2)];
      results.push({ ...median, perfRange: `${runs[0].performance}-${runs.at(-1).performance}` });
    }
  }
} finally {
  await chrome.kill();
}

async function measure(page, form) {
  const runnerResult = await lighthouse(
    `${BASE}${page.path}`,
    {
      port: chrome.port,
      output: "json",
      logLevel: "error",
      onlyCategories: ["performance", "accessibility", "best-practices"],
      ...(page.signedIn ? { extraHeaders: { Cookie: cookie } } : {}),
    },
    form === "desktop" ? desktop : undefined,
  );
  const lhr = runnerResult.lhr;
  if (lhr.runtimeError) throw new Error(`${page.name} ${form}: ${lhr.runtimeError.message}`);
  const finalUrl = lhr.finalDisplayedUrl;
  if (page.signedIn && !new URL(finalUrl).pathname.startsWith("/app"))
    throw new Error(`${page.name}: ended at ${finalUrl}, not signed in`);
  const requests = lhr.audits["network-requests"]?.details?.items ?? [];
  const scriptBytes = requests
    .filter((r) => r.resourceType === "Script")
    .reduce((sum, r) => sum + (r.transferSize ?? 0), 0);
  const score = (id) => Math.round((lhr.categories[id]?.score ?? 0) * 100);
  return {
    page: page.name,
    form,
    performance: score("performance"),
    accessibility: score("accessibility"),
    bestPractices: score("best-practices"),
    lcpMs: Math.round(lhr.audits["largest-contentful-paint"].numericValue),
    tbtMs: Math.round(lhr.audits["total-blocking-time"].numericValue),
    cls: Number(lhr.audits["cumulative-layout-shift"].numericValue.toFixed(3)),
    scriptKb: Math.round(scriptBytes / 1024),
    consoleErrors: (lhr.audits["errors-in-console"]?.details?.items ?? []).map(
      (i) =>
        `${i.source ?? ""} ${String(i.description ?? "").slice(0, 160)} ${i.sourceLocation?.url ?? i.url ?? ""}`,
    ),
    failing: Object.values(lhr.audits)
      .filter((a) => a.score !== null && a.score < 0.9 && a.scoreDisplayMode === "binary")
      .map((a) => a.id),
    benchmarkIndex: Math.round(lhr.environment?.benchmarkIndex ?? 0),
  };
}

const over = [];
for (const r of results) {
  for (const k of ["performance", "accessibility", "bestPractices"])
    if (r[k] < BUDGET.score * 100) over.push(`${r.page} ${r.form}: ${k} ${r[k]} < ${BUDGET.score * 100}`);
  if (r.lcpMs > BUDGET.lcpMs) over.push(`${r.page} ${r.form}: LCP ${r.lcpMs} ms > ${BUDGET.lcpMs} ms`);
  if (r.page === "dashboard" && r.scriptKb > BUDGET.shellJsKb)
    over.push(`${r.page} ${r.form}: ${r.scriptKb} KB of JavaScript > ${BUDGET.shellJsKb} KB`);
}

console.table(results.map(({ failing, consoleErrors, ...r }) => r));
for (const r of results)
  if (r.consoleErrors.length) console.log(`${r.page} ${r.form} console: ${r.consoleErrors.join(" | ")}`);
for (const r of results)
  if (r.failing.length) console.log(`${r.page} ${r.form} failing audits: ${r.failing.join(", ")}`);
mkdirSync(".lighthouse", { recursive: true });
writeFileSync(
  ".lighthouse/summary.json",
  `${JSON.stringify({ at: new Date().toISOString(), budget: BUDGET, results, over }, null, 2)}\n`,
);
if (over.length) {
  console.error(`Over budget:\n  ${over.join("\n  ")}`);
  process.exit(1);
}
console.log("Within budget.");
