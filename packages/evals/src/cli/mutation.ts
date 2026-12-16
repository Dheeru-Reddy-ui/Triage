import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateM, loadSnapshots, M_PER_OPERATOR, M_SEED } from "../mutation/generate";
import { E2_NUMBER, OPERATORS, type OpId } from "../mutation/operators";
import { type CaseResult, checkThresholds, evaluateCase, gateMetrics, rulesEngine } from "../run/gate-eval";
import { describeRevision, revision } from "../run/revision";
import { repoRoot } from "../run/sets";
import { type Proportion, wilson } from "../run/stats";

/**
 * pnpm evals:mutation [--per 75] [--ops select_in_loop,breakpoint] [--show-failures 30] [--no-write]
 * Set M (plan E.2): builds the mutation cases from the repositories `pnpm ingest` fetched, runs the
 * deterministic gate on each, and scores blocker recall, false blocks, decisions and exact lines,
 * per operator and overall. Records keep findings without messages or fingerprints, so no generated
 * credential lands in evals/runs.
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

/**
 * A finding without its message and fingerprint: either can quote a statement the mutation inserted,
 * and set M's credentials are generated per run and never stored.
 */
function bare<F extends object>(f: F): F {
  const { message: _m, fingerprint: _f, ...rest } = f as F & { message?: unknown; fingerprint?: unknown };
  return rest as F;
}

function strip(r: CaseResult): CaseResult {
  return { ...r, findings: r.findings.map(bare), forbidden: r.forbidden.map(bare) };
}

async function main() {
  const root = repoRoot();
  const per = Number(arg("per") ?? M_PER_OPERATOR);
  const ops = arg("ops")?.split(",") as OpId[] | undefined;
  const t0 = Date.now();
  const snapshots = await loadSnapshots(root);
  const { cases, report } = generateM(snapshots, { perOperator: per, seed: M_SEED, ops });
  const built = Date.now();
  console.log(
    `set M: ${cases.length} cases from ${snapshots.map((s) => `${s.repo} (${s.objects.size})`).join(", ")} in ${((built - t0) / 1000).toFixed(1)} s`,
  );

  // One repository at a time, so every case reuses that repository's parsed target state (the
  // gate keeps the last three); downgrades change the target itself, so they go last in each group.
  const order = [...cases].sort(
    (a, b) =>
      a.repo.localeCompare(b.repo) ||
      Number(a.mutation.newer !== undefined) - Number(b.mutation.newer !== undefined) ||
      a.scenario.id.localeCompare(b.scenario.id),
  );
  const results: CaseResult[] = [];
  const repoOf = new Map<string, string>();
  for (const [i, c] of order.entries()) {
    repoOf.set(c.scenario.id, c.repo);
    results.push(strip(evaluateCase(c.scenario, rulesEngine)));
    if ((i + 1) % 100 === 0)
      console.log(`  ${i + 1}/${order.length} (${((Date.now() - built) / 1000).toFixed(0)} s)`);
  }
  results.sort((a, b) => a.id.localeCompare(b.id));
  const m = gateMetrics(results);
  const thresholds = checkThresholds("M", m);
  const rev = revision(root);

  console.log(
    `\nTRiage eval: set M, ${m.cases} cases, engine rules, commit ${describeRevision(rev)}, ${((Date.now() - t0) / 1000).toFixed(1)} s`,
  );
  console.log(`  blocker recall      ${pct(m.blockerRecall)}`);
  console.log(`  false-block rate    ${pct(m.falseBlockRate)}`);
  console.log(`  decision accuracy   ${pct(m.decisionAccuracy)}`);
  console.log(`  exact line          ${pct(m.exactLine)}`);
  console.log(`  check attribution   ${pct(m.checkAttribution)}`);
  console.log(
    `  latency per case    p50 ${m.latencyMs.p50} ms, p95 ${m.latencyMs.p95} ms, max ${m.latencyMs.max} ms`,
  );

  console.log("\n  operator                     E.2  cases  decision  attributed  exact line");
  const byOp: Record<
    string,
    { cases: number; decision: Proportion; attributed: Proportion; line: Proportion }
  > = {};
  for (const op of Object.keys(OPERATORS) as OpId[]) {
    const rs = results.filter((r) => r.class === op);
    if (rs.length === 0) continue;
    const row = {
      cases: rs.length,
      decision: wilson(rs.filter((r) => r.predicted === r.expected).length, rs.length),
      attributed: wilson(
        rs.reduce((s, r) => s + r.attributed, 0),
        rs.reduce((s, r) => s + r.expectedFindings, 0),
      ),
      line: wilson(
        rs.reduce((s, r) => s + r.lineHit, 0),
        rs.reduce((s, r) => s + r.lineEligible, 0),
      ),
    };
    byOp[op] = row;
    const f = (p: Proportion) => (p.value === null ? "   n/a" : `${(p.value * 100).toFixed(1).padStart(5)}%`);
    console.log(
      `  ${op.padEnd(28)} ${E2_NUMBER[op].padEnd(4)} ${String(row.cases).padStart(5)}   ${f(row.decision)}     ${f(row.attributed)}      ${f(row.line)}`,
    );
  }
  console.log("\n  sites and cases built per operator:");
  for (const r of report)
    console.log(
      `    ${r.op.padEnd(26)} built ${String(r.built).padStart(3)} of ${String(r.tried).padStart(3)} tried; sites ${Object.entries(
        r.sites,
      )
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")}`,
    );

  const failures = results.filter((r) => !r.pass);
  const show = Number(arg("show-failures") ?? 25);
  if (failures.length > 0) {
    console.log(
      `\n${failures.length} case(s) not fully passing (showing ${Math.min(show, failures.length)}):`,
    );
    for (const r of failures.slice(0, show)) {
      console.log(`  ${r.id} [${repoOf.get(r.id)}] ${r.expected}->${r.predicted} | ${r.title}`);
      for (const x of r.missing) console.log(`    missing: ${JSON.stringify(x)}`);
      for (const f of r.forbidden)
        console.log(
          `    forbidden: ${f.severity} ${f.check}${f.rule ? `/${f.rule}` : ""} ${f.object ?? ""}:${f.line ?? ""}`,
        );
      for (const f of r.findings.filter((x) => x.severity !== "INFO").slice(0, 4))
        console.log(
          `    found: ${f.severity} ${f.check}${f.rule ? `/${f.rule}` : ""} ${f.object ?? ""}${f.line ? `:${f.line}` : ""}`,
        );
      if (r.error) console.log(`    error: ${r.error.split("\n")[0]}`);
    }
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
      set: "M",
      engine: "rules",
      commit: rev.commit,
      dirty: rev.dirty,
      date: new Date().toISOString(),
      seed: M_SEED,
      perOperator: per,
      repos: snapshots.map((s) => ({ repo: s.repo, objects: s.objects.size })),
      generation: report,
      metrics: m,
      byOperator: byOp,
      thresholds,
      results: results.map((r) => ({ ...r, repo: repoOf.get(r.id) })),
    };
    writeFileSync(join(dir, `M-${stamp}.json`), `${JSON.stringify(record, null, 2)}\n`);
    writeFileSync(join(dir, "latest-M.json"), `${JSON.stringify(record, null, 2)}\n`);
  }
  if (!ops && thresholds.some((x) => !x.ok)) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
