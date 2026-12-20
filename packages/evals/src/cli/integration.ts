import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { I_PER_OPERATOR, I_SEED } from "../integration/cases";
import { byOperator, integrationMetrics, runIntegration } from "../integration/eval";
import { loadIntegrationSources } from "../integration/sources";
import { describeRevision, revision } from "../run/revision";
import { repoRoot } from "../run/sets";
import type { Proportion } from "../run/stats";

/**
 * pnpm evals:integration [--per 20] [--show-failures 30] [--no-write]
 * Set I (plan P11): mutations of SAP's real integration content. The OData contract diff on the
 * CAP samples' CDS and EDMX, the 10 CPI rules on SAP's integration recipes, the MTA diff on CAP
 * sflight's descriptor. Needs `pnpm ingest` (the pinned repositories in the local git store).
 */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const pct = (p: Proportion) =>
  p.value === null
    ? "n/a"
    : `${(p.value * 100).toFixed(1)}% (${p.k}/${p.n}, 95% CI ${((p.low ?? 0) * 100).toFixed(1)}-${((p.high ?? 0) * 100).toFixed(1)})`;

/** Plan P11's done-when, E.3's targets for blockers and false blocks. */
const THRESHOLDS = [
  { metric: "contractCaught", op: ">=", value: 1 },
  { metric: "contractExact", op: ">=", value: 0.98 },
  { metric: "contractFalseBlock", op: "<=", value: 0.02 },
  { metric: "cpiCaught", op: ">=", value: 0.995 },
  { metric: "cpiFalseBlock", op: "<=", value: 0.02 },
  { metric: "mtaCaught", op: ">=", value: 0.995 },
  { metric: "mtaFalseBlock", op: "<=", value: 0.02 },
  { metric: "blockerRecall", op: ">=", value: 0.995 },
  { metric: "decisions", op: ">=", value: 0.99 },
] as const;

async function main() {
  const root = repoRoot();
  const per = Number(arg("per") ?? I_PER_OPERATOR);
  const t0 = Date.now();
  const src = await loadIntegrationSources(root);
  const t1 = Date.now();
  const run = runIntegration(src, per);
  const t2 = Date.now();
  const m = integrationMetrics(run.cases);
  const rev = revision(root);
  const n = (f: string) => run.cases.filter((c) => c.family === f).length;

  console.log(
    `TRiage eval: set I (integration), commit ${describeRevision(rev)}, ${((t2 - t0) / 1000).toFixed(1)} s (read ${((t1 - t0) / 1000).toFixed(1)} s)`,
  );
  console.log(
    `  sources: ${src.cap.map((s) => `${s.source}@${s.commit.slice(0, 7)} (${s.files.size} files)`).join(", ")}; ${run.counts.iflows} iFlows from ${[...new Set(src.iflows.map((a) => `${a.source}@${a.commit.slice(0, 7)}`))].join(", ")}`,
  );
  console.log(`  cases: contract ${n("contract")}, cpi ${n("cpi")}, mta ${n("mta")}`);
  console.log(`  contract caught         ${pct(m.contractCaught)}`);
  console.log(`  contract exact place    ${pct(m.contractExact)}`);
  console.log(`  contract false blocks   ${pct(m.contractFalseBlock)}`);
  console.log(`  CPI rule caught         ${pct(m.cpiCaught)}`);
  console.log(`    exact script line     ${pct(m.cpiExactLine)}`);
  console.log(`  CPI false blocks        ${pct(m.cpiFalseBlock)}`);
  console.log(`  CPI harmless quiet      ${pct(m.cpiQuiet)}`);
  console.log(`  MTA blockers caught     ${pct(m.mtaCaught)}`);
  console.log(`  MTA false blocks        ${pct(m.mtaFalseBlock)}`);
  console.log(`  blocker recall (all)    ${pct(m.blockerRecall)}`);
  console.log(`  false blocks (all)      ${pct(m.falseBlock)}`);
  console.log(`  decisions (all)         ${pct(m.decisions)}`);
  console.log(`  exact place (all)       ${pct(m.exact)}`);
  console.log("\nby operator (cases, correct decisions, exact):");
  for (const o of byOperator(run.cases))
    console.log(
      `  ${o.op.padEnd(34)} ${o.kind.padEnd(9)} ${String(o.n).padStart(3)}  ${String(o.correct).padStart(3)}  ${String(o.exact).padStart(3)}`,
    );
  console.log("\nCPI rules on the unmutated recipes for PRD (findings, iFlows):");
  for (const [rule, v] of Object.entries(run.baseline))
    console.log(`  ${rule.padEnd(32)} ${String(v.findings).padStart(4)}  ${String(v.iflows).padStart(4)}`);

  const show = Number(arg("show-failures") ?? 30);
  const bad = run.cases.filter((c) => !c.correct || !c.exact);
  if (bad.length) {
    console.log(`\n${bad.length} case(s) not passing (showing ${Math.min(show, bad.length)}):`);
    for (const c of bad.slice(0, show))
      console.log(
        `  ${c.id} ${c.op} [${c.site}] ${c.decision} expected ${c.expected.decision} ${c.expected.rules.join("|")}@${c.expected.ref ?? ""}${c.expected.line ? `:${c.expected.line}` : ""}; found ${c.found.join(", ") || "nothing"}${c.error ? `; error ${c.error}` : ""}`,
      );
  }

  const thresholds = THRESHOLDS.map((t) => {
    const actual = m[t.metric].value;
    const ok = actual !== null && (t.op === ">=" ? actual >= t.value : actual <= t.value);
    return { t, actual, ok };
  });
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
      set: "I",
      commit: rev.commit,
      dirty: rev.dirty,
      date: new Date().toISOString(),
      seed: I_SEED,
      perOperator: per,
      sources: [
        ...src.cap.map((s) => ({ source: s.source, commit: s.commit, files: s.files.size })),
        ...[...new Map(src.iflows.map((a) => [a.source, a.commit])).entries()].map(([source, commit]) => ({
          source,
          commit,
          iflows: run.counts.iflows,
        })),
      ],
      counts: { contract: n("contract"), cpi: n("cpi"), mta: n("mta"), ...run.counts },
      metrics: m,
      thresholds,
      byOperator: byOperator(run.cases),
      baseline: run.baseline,
      cases: run.cases,
    };
    writeFileSync(join(dir, `I-${stamp}.json`), `${JSON.stringify(record, null, 2)}\n`);
    writeFileSync(join(dir, "latest-I.json"), `${JSON.stringify(record, null, 2)}\n`);
  }
  if (thresholds.some((x) => !x.ok)) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
