import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CaseResult, checkThresholds, evaluateCase, gateMetrics, rulesEngine } from "../run/gate-eval";
import { loadSet, repoRoot } from "../run/sets";
import type { Proportion } from "../run/stats";

/**
 * pnpm evals run --set G [--filter <id substring>] [--verbose] [--no-write]
 * Runs an eval set through the engine, prints the metrics of docs/metrics.md with Wilson 95%
 * intervals, writes evals/runs/<set>-<time>.json and exits 1 when a threshold fails.
 */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

function pct(p: Proportion): string {
  if (p.value === null) return "n/a";
  const f = (x: number | null) => `${((x ?? 0) * 100).toFixed(1)}%`;
  return `${f(p.value).padStart(6)}  (${p.k}/${p.n}, 95% CI ${f(p.low)}-${f(p.high)})`;
}

function describeFailure(r: CaseResult): string {
  const lines = [
    `  ${r.id} [${r.class ?? "-"}] ${r.title}`,
    `    decision: expected ${r.expected}, got ${r.predicted}`,
  ];
  if (r.rcExpected !== undefined && r.rcExpected !== r.rcPredicted)
    lines.push(`    rc: expected ${r.rcExpected}, got ${r.rcPredicted}`);
  if (r.orderOk === false) lines.push("    planner order differs");
  if (r.cycleOk === false) lines.push("    cycle detection differs");
  for (const m of r.missing) lines.push(`    missing: ${JSON.stringify(m)}`);
  for (const f of r.forbidden) lines.push(`    forbidden: ${JSON.stringify(f)}`);
  if (r.error) lines.push(`    error: ${r.error.split("\n").slice(0, 4).join(" | ")}`);
  if (r.missing.length > 0 || r.forbidden.length > 0 || r.predicted !== r.expected) {
    for (const f of r.findings.filter((x) => x.severity !== "INFO").slice(0, 12))
      lines.push(
        `      got ${f.severity} ${f.check}${f.rule ? `/${f.rule}` : ""} ${f.object ?? ""}${f.line ? `:${f.line}` : ""}${f.ref ? ` ref=${f.ref}` : ""}`,
      );
  }
  return lines.join("\n");
}

function main(): void {
  const cmd = process.argv[2];
  if (cmd !== "run") {
    console.error("usage: pnpm evals run --set G|M|A|L [--filter text] [--verbose] [--no-write]");
    process.exit(2);
  }
  const set = (arg("set") ?? "G").toUpperCase();
  const filter = arg("filter");
  const root = repoRoot();
  const { scenarios } = loadSet(set, root);
  const chosen = scenarios.filter(
    (s) => !filter || s.id.includes(filter) || (s.class ?? "").includes(filter),
  );
  if (chosen.length === 0) {
    console.error(`set ${set}: no scenarios${filter ? ` match ${filter}` : ""}`);
    process.exit(2);
  }
  const t0 = Date.now();
  const results = chosen.map((s) => evaluateCase(s, rulesEngine));
  const m = gateMetrics(results);
  const thresholds = checkThresholds(set, m);
  let commit = "unknown";
  try {
    commit = execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {}

  console.log(
    `\nTRiage eval: set ${set}, ${m.cases} cases, engine rules (P1), commit ${commit}, ${((Date.now() - t0) / 1000).toFixed(1)} s`,
  );
  console.log(`  blocker recall      ${pct(m.blockerRecall)}`);
  console.log(`  false-block rate    ${pct(m.falseBlockRate)}`);
  console.log(`  decision accuracy   ${pct(m.decisionAccuracy)}`);
  console.log(`  exact line          ${pct(m.exactLine)}`);
  console.log(`  check attribution   ${pct(m.checkAttribution)}`);
  console.log(`  decision lowered    ${pct(m.decisionLowered)}`);
  console.log(`  rc predicted        ${pct(m.rcAccuracy)}`);
  if (m.orderAccuracy.n > 0) console.log(`  planner order       ${pct(m.orderAccuracy)}`);
  if (m.cycleAccuracy.n > 0) console.log(`  cycle detection     ${pct(m.cycleAccuracy)}`);
  const modules = Object.entries(m.byModule).sort();
  if (modules.length > 1) {
    console.log(
      `  by module           ${modules.map(([k, v]) => `${k} ${v.pass}/${v.cases} passing`).join(", ")}`,
    );
  }
  console.log(`  cases fully passing ${pct(m.casePass)}`);
  console.log(
    `  latency per case    p50 ${m.latencyMs.p50} ms, p95 ${m.latencyMs.p95} ms, max ${m.latencyMs.max} ms`,
  );
  if (flag("verbose")) {
    console.log("\n  by class:");
    for (const [c, v] of Object.entries(m.byClass).sort())
      console.log(`    ${c.padEnd(22)} ${v.correct}/${v.cases}`);
  }
  if (flag("show")) {
    for (const r of results) {
      console.log(
        `\n${r.pass ? "ok  " : "FAIL"} ${r.id} ${r.expected}->${r.predicted} rc ${r.rcPredicted} | ${r.title}`,
      );
      for (const f of r.findings)
        console.log(
          `      ${f.severity.padEnd(5)} ${f.check}${f.rule ? `/${f.rule}` : ""} ${f.object ?? ""}${f.line ? `:${f.line}` : ""}${f.ref ? ` ref=${f.ref}` : ""}`,
        );
    }
  }
  const failures = results.filter((r) => !r.pass);
  if (failures.length > 0) {
    console.log(`\n${failures.length} case(s) not fully passing:`);
    for (const r of failures) console.log(describeFailure(r));
  }
  console.log("\nthresholds:");
  for (const { t, actual, ok } of thresholds)
    console.log(
      `  ${ok ? "ok  " : "FAIL"} ${t.metric} ${t.op} ${t.value} (actual ${actual === null ? "n/a" : actual.toFixed(4)})`,
    );

  if (!flag("no-write")) {
    const dir = join(root, "evals/runs");
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const record = {
      set,
      engine: "rules",
      commit,
      date: new Date().toISOString(),
      filter: filter ?? null,
      metrics: m,
      thresholds,
      results,
    };
    writeFileSync(join(dir, `${set}-${stamp}.json`), `${JSON.stringify(record, null, 2)}\n`);
    writeFileSync(join(dir, `latest-${set}.json`), `${JSON.stringify(record, null, 2)}\n`);
  }
  if (!filter && thresholds.some((x) => !x.ok)) process.exit(1);
}

main();
