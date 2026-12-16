import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PromptRegistry, type ReviewEvent, review } from "@triage/ai";
import type { Landscape } from "@triage/core";
import { type AiCaseRecord, aiMetrics, recordOf } from "../harness/ai-eval";
import { Cassette, type CassetteMode } from "../harness/cassette";
import { runResumable } from "../harness/resumable";
import { makeRunner, RUNNERS, type RunnerKind } from "../harness/runners";
import { describeRevision, revision } from "../run/revision";
import { loadSet, repoRoot } from "../run/sets";
import type { Proportion } from "../run/stats";
import type { ResolvedScenario } from "../scenario/load";

/**
 * pnpm evals:ai [--runner standin|offline|hosted|local] [--filter G-ABAP-0] [--limit N]
 *   [--pin reviewer=nvidia:z-ai/glm-5.3 ...] [--cassette record|replay] [--cassette-file path]
 *   [--state path] [--daily-calls 8000] [--rpm 35] [--label name] [--no-write] [--strict]
 *
 * Runs the full review (gate, agent, verifier) over set G's gate cases on one runner and reports
 * the AI metrics of plan E.3 with Wilson 95% intervals. --cassette record keeps every provider
 * response; --cassette replay scores a recorded run with no network (CI, E.5). --state makes the run
 * resumable under a daily call quota (EvalRunWorkflow). Exits 1 if a decision was ever lowered
 * below the deterministic gate (the merge rule forbids it), and with --strict also below the
 * E.3 decision-accuracy target.
 */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const args = (name: string) =>
  process.argv.flatMap((a, i) => (a === `--${name}` ? [process.argv[i + 1] ?? ""] : []));
const flag = (name: string) => process.argv.includes(`--${name}`);

function pct(p: Proportion): string {
  if (p.value === null) return "   n/a";
  const f = (x: number | null) => `${((x ?? 0) * 100).toFixed(1)}%`;
  return `${f(p.value).padStart(6)}  (${p.k}/${p.n}, 95% CI ${f(p.low)}-${f(p.high)})`;
}

async function main(): Promise<void> {
  const root = repoRoot();
  const kind = (arg("runner") ?? "standin") as RunnerKind;
  if (!RUNNERS.includes(kind)) throw new Error(`--runner must be one of ${RUNNERS.join(", ")}`);
  const pin = Object.fromEntries(
    args("pin").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i), p.slice(i + 1)];
    }),
  );
  const label =
    arg("label") ??
    [
      kind,
      ...Object.values(pin).map((m) =>
        m
          .split("/")
          .pop()
          ?.replace(/[^a-zA-Z0-9.-]/g, "_"),
      ),
    ].join("-");
  const filter = arg("filter");
  const limit = Number(arg("limit") ?? Number.POSITIVE_INFINITY);
  const scenarios = loadSet("G", root)
    .scenarios.filter((s) => s.module === "gate" && (!filter || s.id.includes(filter)))
    .slice(0, limit);

  const mode = arg("cassette") as CassetteMode | undefined;
  const cassette = mode
    ? new Cassette(arg("cassette-file") ?? join(root, "evals", "cassettes", `G-${label}.jsonl`), mode)
    : undefined;
  const runner = await makeRunner({ kind, pin, cassette });
  const t0 = Date.now();
  const runCase = async (s: ResolvedScenario) => {
    const events: ReviewEvent[] = [];
    const before = runner.calls();
    const o = await review({
      landscape: s.landscape as Landscape,
      request: s.review,
      router: runner.router,
      offlineReason: kind === "offline" ? "the offline runner uses no model" : undefined,
      mode: "public",
      noCache: true,
      onEvent: (e) => events.push(e),
    });
    return { record: recordOf(s, o, events), calls: runner.calls() - before };
  };

  let rows: AiCaseRecord[] = [];
  let paused: string | undefined;
  try {
    const state = arg("state");
    if (state) {
      const r = await runResumable<ResolvedScenario, AiCaseRecord>({
        statePath: state,
        runId: label,
        cases: scenarios.map((s) => ({ id: s.id, input: s })),
        run: async (s) => {
          const { record, calls } = await runCase(s);
          // A model run that fell back to the offline floor ran out of quota or providers: retry later.
          if (kind !== "offline" && record.source === "offline") return { deferred: true, calls };
          return { result: record, calls };
        },
        dailyCalls: Number(arg("daily-calls") ?? 8000),
        callsPerCase: 6,
        rpm: Number(arg("rpm") ?? 35),
      });
      rows = scenarios.map((s) => r.results[s.id]).filter((x): x is AiCaseRecord => !!x);
      paused = r.pausedUntil;
      console.log(`resumable run ${label}: ${r.done} done, ${r.failed} failed, ${r.pending} pending`);
      if (paused) console.log(`  paused for the day's quota until ${paused}; run again to continue`);
    } else for (const s of scenarios) rows.push((await runCase(s)).record);
  } finally {
    cassette?.save();
    await runner.stop();
  }

  const m = aiMetrics(rows);
  const rev = revision(root);
  console.log(
    `\nTRiage AI eval: set G (gate), ${m.cases} cases, runner ${label}, commit ${describeRevision(rev)}, ${((Date.now() - t0) / 1000).toFixed(1)} s`,
  );
  for (const [role, list] of Object.entries(runner.models))
    console.log(`  ${role.padEnd(9)} ${list.join(" > ")}`);
  const show: Array<[string, Proportion]> = [
    ["decision accuracy", m.decisionAccuracy],
    ["decision lowered", m.decisionLowered],
    ["raises correct", m.raisesCorrect],
    ["coverage", m.answerRate],
    ["selective accuracy", m.selectiveAccuracy],
    ["needs a human", m.needsHuman],
    ["citation validity", m.citationValidity],
    ["citations held", m.citationsHeld],
    ["claims dropped", m.claimsDropped],
    ["tool calls valid", m.toolCallsValid],
    ["structured valid", m.structuredValid],
    ["first-pass valid", m.firstPassValid],
    ["AI-only precision", m.aiOnlyPrecision],
    ["AI-only recall", m.aiOnlyRecall],
    ["availability", m.availability],
  ];
  for (const [name, p] of show) console.log(`  ${name.padEnd(19)} ${pct(p)}`);
  console.log(
    `  AI-only, unlabeled  ${m.aiOnlyUnlabeled} finding(s) in cases without AI labels (not scored)`,
  );
  console.log(
    `  latency per case    p50 ${m.latencyMs.p50} ms, p95 ${m.latencyMs.p95} ms · cost $${m.costUsd}`,
  );
  if (cassette)
    console.log(
      `  cassette ${cassette.mode}: ${cassette.stats.hits} hits, ${cassette.stats.misses} misses, ${cassette.stats.recorded} recorded`,
    );
  const wrong = rows.filter((r) => r.final !== r.expected);
  if (wrong.length > 0) {
    console.log(`\n${wrong.length} case(s) with a different decision:`);
    for (const r of wrong.slice(0, 40))
      console.log(`  ${r.id} expected ${r.expected}, gate ${r.gate}, final ${r.final}: ${r.basis}`);
  }

  if (!flag("no-write")) {
    const dir = join(root, "evals", "runs");
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const record = {
      set: "G",
      kind: "ai",
      runner: kind,
      label,
      commit: rev.commit,
      dirty: rev.dirty,
      date: new Date().toISOString(),
      models: runner.models,
      prompts: PromptRegistry.load()
        .list()
        .map((p) => ({ id: p.id, version: p.version, hash: p.hash })),
      cassette: cassette ? { mode: cassette.mode, ...cassette.stats } : null,
      pausedUntil: paused ?? null,
      metrics: m,
      results: rows,
    };
    writeFileSync(join(dir, `AI-${label}-${stamp}.json`), `${JSON.stringify(record, null, 1)}\n`);
    writeFileSync(join(dir, `latest-AI-${label}.json`), `${JSON.stringify(record, null, 1)}\n`);
  }
  const lowered = (m.decisionLowered.value ?? 0) > 0;
  const below = flag("strict") && (m.decisionAccuracy.value ?? 0) < 0.99;
  // A replay that missed scored a different review than the one recorded: re-record, don't trust it.
  const stale = cassette?.mode === "replay" && cassette.stats.misses > 0;
  if (stale)
    console.error(
      `\n${cassette?.stats.misses} replay miss(es): a prompt, a tool's output or the evidence changed since the cassette was recorded. Re-record it: pnpm evals:ai --runner ${kind} --cassette record`,
    );
  if (!filter && (lowered || below || stale)) process.exitCode = 1;
}

await main();
