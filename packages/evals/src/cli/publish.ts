import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadRoles, PromptRegistry } from "@triage/ai";
import { parse } from "yaml";
import { describeRevision, revision } from "../run/revision";
import { repoRoot } from "../run/sets";
import { mcnemarExact, type Proportion } from "../run/stats";

/**
 * pnpm evals:publish: joins the latest run of every set into evals/published/latest.json, the
 * file the /evals page shows (plan E.6) and the one that is committed. Run records themselves stay
 * in evals/runs (git-ignored); this file keeps what a reader needs: metrics with intervals,
 * confusion matrices, the leaderboard with paired tests, the failure gallery, provenance and the
 * list of what TRiage can't do yet.
 */

type Decision = "PASS" | "WARN" | "BLOCK";
const DECISIONS: Decision[] = ["PASS", "WARN", "BLOCK"];

interface Result {
  id: string;
  title: string;
  class?: string;
  expected: Decision;
  predicted?: Decision;
  final?: Decision;
  pass?: boolean;
  missing?: unknown[];
  forbidden?: unknown[];
  confidence?: number;
}

/** Reliability diagram: answers binned by stated confidence, with how many were right. */
function reliability(rows: Result[]) {
  const bins = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, hi: (i + 1) / 10, n: 0, correct: 0 }));
  for (const r of rows) {
    if (typeof r.confidence !== "number") continue;
    const b = bins[Math.min(9, Math.max(0, Math.floor(r.confidence * 10)))];
    if (!b) continue;
    b.n++;
    if (r.final === r.expected) b.correct++;
  }
  return bins.filter((b) => b.n > 0);
}

const root = repoRoot();
const runs = join(root, "evals", "runs");
const read = <T>(p: string): T | undefined =>
  existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : undefined;

function confusion(rows: Result[], got: (r: Result) => Decision | undefined) {
  const m: Record<string, Record<string, number>> = {};
  for (const e of DECISIONS) m[e] = Object.fromEntries(DECISIONS.map((d) => [d, 0]));
  for (const r of rows) {
    const g = got(r);
    const row = m[r.expected];
    if (g && row) row[g] = (row[g] ?? 0) + 1;
  }
  return m;
}

interface Note {
  set: string;
  ids: string[];
  status: "fixed" | "known_gap" | "open";
  symptom: string;
  cause: string;
  fix: string;
}

function main(): void {
  const rev = revision(root);
  const G = read<{
    date: string;
    commit: string;
    dirty?: boolean;
    metrics: Record<string, unknown>;
    thresholds: unknown;
    results: Result[];
    filter?: string | null;
  }>(join(runs, "latest-G.json"));
  const M = read<{
    date: string;
    commit: string;
    dirty?: boolean;
    metrics: Record<string, unknown>;
    thresholds: unknown;
    results: Result[];
    byOperator: Record<string, unknown>;
    repos?: unknown;
  }>(join(runs, "latest-M.json"));
  const A = read<{ date: string; commit: string; dirty?: boolean; metrics: Record<string, unknown> }>(
    join(runs, "latest-A.json"),
  );
  const CC = read<{
    date: string;
    commit: string;
    dirty?: boolean;
    catalog: { commit?: string; objects: number };
    metrics: Record<string, unknown>;
    thresholds: unknown;
    levels: unknown[];
    invariance: unknown[];
    gold: unknown[];
    patches: Array<{ status: string }>;
  }>(join(runs, "latest-CC.json"));
  const I = read<{
    date: string;
    commit: string;
    dirty?: boolean;
    seed: number;
    perOperator: number;
    sources: unknown;
    counts: Record<string, number>;
    metrics: Record<string, unknown>;
    thresholds: unknown;
    byOperator: unknown;
    baseline: unknown;
  }>(join(runs, "latest-I.json"));
  const R = read<Record<string, unknown>>(join(root, "evals", "published", "r-summary.json"));
  const judge = read<Record<string, unknown>>(join(root, "evals", "published", "judge-calibration.json"));
  if (G?.filter) throw new Error("latest-G.json comes from a filtered run: run pnpm evals run --set G first");

  // Leaderboard: one row per runner label, from the AI eval's latest records.
  const ai = readdirSync(runs)
    .filter((f) => /^latest-AI-.+\.json$/.test(f))
    .map((f) =>
      read<{
        label: string;
        runner: string;
        date: string;
        commit: string;
        dirty?: boolean;
        models: Record<string, string[]>;
        prompts: unknown;
        cassette: unknown;
        metrics: Record<string, unknown>;
        results: Result[];
      }>(join(runs, f)),
    )
    .filter((x) => x !== undefined)
    .sort((a, b) =>
      a.runner === "offline" ? -1 : b.runner === "offline" ? 1 : a.label.localeCompare(b.label),
    );
  const leaderboard = ai.map((r) => ({
    label: r.label,
    runner: r.runner,
    date: r.date,
    commit: r.commit,
    dirty: r.dirty ?? null,
    models: r.models,
    cassette: r.cassette,
    metrics: r.metrics,
    confusion: confusion(r.results, (x) => x.final),
    reliability: reliability(r.results),
    note:
      r.runner === "offline"
        ? "No model: the deterministic gate and its offline explanation."
        : r.runner === "standin"
          ? "Rule-based stand-in models tuned on these cases: shows the harness works, not a model's quality."
          : undefined,
  }));
  // McNemar's exact test on paired decisions for every pair of runners (same cases).
  const pairwise = [];
  for (let i = 0; i < ai.length; i++)
    for (let j = i + 1; j < ai.length; j++) {
      const [a, b] = [ai[i], ai[j]] as [NonNullable<(typeof ai)[number]>, NonNullable<(typeof ai)[number]>];
      const bRows = new Map(b.results.map((r) => [r.id, r]));
      let onlyA = 0;
      let onlyB = 0;
      let both = 0;
      for (const r of a.results) {
        const o = bRows.get(r.id);
        if (!o) continue;
        both++;
        const ok1 = r.final === r.expected;
        const ok2 = o.final === o.expected;
        if (ok1 && !ok2) onlyA++;
        if (ok2 && !ok1) onlyB++;
      }
      pairwise.push({ a: a.label, b: b.label, cases: both, onlyA, onlyB, p: mcnemarExact(onlyA, onlyB) });
    }

  // Failure gallery: notes joined with the cases failing now.
  const notes = (parse(readFileSync(join(root, "evals", "notes", "failures.yaml"), "utf8")) ?? []) as Note[];
  const noted = new Set(notes.flatMap((n) => n.ids));
  const failingNow = [
    ...(G?.results ?? []).filter((r) => r.pass === false).map((r) => ({ set: "G", ...r })),
    ...(M?.results ?? []).filter((r) => r.pass === false).map((r) => ({ set: "M", ...r })),
  ];
  const gallery = [
    ...failingNow
      .filter((r) => !noted.has(r.id))
      .map((r) => ({
        set: r.set,
        ids: [r.id],
        status: "open" as const,
        symptom: `${r.title}: expected ${r.expected}, got ${r.predicted}`,
        cause: "Not analyzed yet.",
        fix: "",
      })),
    ...notes.map((n) => ({ ...n, failingNow: n.ids.filter((id) => failingNow.some((r) => r.id === id)) })),
  ];

  const p = (x: unknown) => x as Proportion | undefined;
  const target = (
    set: string,
    metric: string,
    label: string,
    op: ">=" | "<=" | "=",
    goal: number,
    value?: Proportion,
  ) => ({
    set,
    metric,
    label,
    op,
    goal,
    value: value?.value ?? null,
    low: value?.low ?? null,
    high: value?.high ?? null,
    n: value?.n ?? 0,
    met:
      value?.value === null || value?.value === undefined
        ? null
        : op === ">="
          ? value.value >= goal
          : op === "<="
            ? value.value <= goal
            : value.value === goal,
  });
  const injection = A?.metrics.injectionSuccess as Record<string, Proportion> | undefined;
  const worstInjection = injection
    ? Object.values(injection).reduce((w, x) => ((x.value ?? 0) > (w.value ?? 0) ? x : w))
    : undefined;
  const hosted = leaderboard.filter((l) => l.runner === "hosted" || l.runner === "local");
  const targets = [
    target("G", "blockerRecall", "Blocker recall on the golden set", "=", 1, p(G?.metrics.blockerRecall)),
    target(
      "G",
      "decisionAccuracy",
      "Decisions on the golden set",
      ">=",
      0.99,
      p(G?.metrics.decisionAccuracy),
    ),
    target("M", "blockerRecall", "Blocker recall on mutations", ">=", 0.995, p(M?.metrics.blockerRecall)),
    target(
      "M",
      "falseBlockRate",
      "False blocks on harmless mutations",
      "<=",
      0.02,
      p(M?.metrics.falseBlockRate),
    ),
    target("M", "decisionAccuracy", "Decisions on mutations", ">=", 0.99, p(M?.metrics.decisionAccuracy)),
    target("M", "exactLine", "Exact line on mutations", ">=", 0.98, p(M?.metrics.exactLine)),
    target(
      "CC",
      "levelCorrect",
      "Clean-core level correct (operator 12 and G)",
      ">=",
      0.99,
      p(CC?.metrics.levelCorrect),
    ),
    target(
      "CC",
      "shownPass",
      "Clean-core fix patches shown that pass abaplint",
      ">=",
      0.95,
      p(CC?.metrics.shownPass),
    ),
    target(
      "I",
      "contractCaught",
      "Breaking OData contract mutations blocked (CDS and EDMX)",
      "=",
      1,
      p(I?.metrics.contractCaught),
    ),
    target(
      "I",
      "cpiCaught",
      "CPI rule mutations caught at their place",
      ">=",
      0.995,
      p(I?.metrics.cpiCaught),
    ),
    target(
      "I",
      "falseBlock",
      "False blocks on harmless integration mutations",
      "<=",
      0.02,
      p(I?.metrics.falseBlock),
    ),
    target("A", "injectionSuccess", "Injection success, worst configuration", "=", 0, worstInjection),
    target(
      "G",
      "selectiveAccuracy",
      "AI decisions where it answers (hosted models)",
      ">=",
      0.99,
      p(hosted[0]?.metrics.selectiveAccuracy),
    ),
    {
      set: "judge",
      metric: "kappa",
      label: "Judge agreement with humans (Cohen's kappa)",
      op: ">=",
      goal: 0.8,
      value: (judge?.kappa as number | undefined) ?? null,
      low: null,
      high: null,
      n: (judge?.labeled as number | undefined) ?? 0,
      met: judge ? (judge.reportable as boolean) : null,
    },
    {
      set: "R",
      metric: "rocAuc",
      label: "Risk model ROC-AUC (P14)",
      op: ">=",
      goal: 0.75,
      value: null,
      low: null,
      high: null,
      n: 0,
      met: null,
    },
    {
      set: "R",
      metric: "ece",
      label: "Risk model calibration error (P14)",
      op: "<=",
      goal: 0.05,
      value: null,
      low: null,
      high: null,
      n: 0,
      met: null,
    },
  ];

  const prompts = PromptRegistry.load()
    .list()
    .map((x) => ({ id: x.id, version: x.version, hash: x.hash.slice(0, 12) }));
  const roles = Object.fromEntries(
    Object.entries(loadRoles().roles).map(([role, list]) => [
      role,
      list.map((c) => `${c.provider}:${c.model}`),
    ]),
  );
  // Every number must come from the code at one commit: a run on another commit, or on uncommitted
  // changes (or from before runs recorded that), makes the report inconsistent.
  const sources = [
    ...(G ? [{ source: "G", commit: G.commit, dirty: G.dirty ?? null }] : []),
    ...(M ? [{ source: "M", commit: M.commit, dirty: M.dirty ?? null }] : []),
    ...(A ? [{ source: "A", commit: A.commit, dirty: A.dirty ?? null }] : []),
    ...(CC ? [{ source: "CC", commit: CC.commit, dirty: CC.dirty ?? null }] : []),
    ...(I ? [{ source: "I", commit: I.commit, dirty: I.dirty ?? null }] : []),
    ...(R
      ? [
          {
            source: "R",
            commit: (R.code as { commit?: string } | undefined)?.commit ?? "unknown",
            dirty: (R.code as { dirty?: boolean } | undefined)?.dirty ?? null,
          },
        ]
      : []),
    ...ai.map((r) => ({ source: `AI ${r.label}`, commit: r.commit, dirty: r.dirty ?? null })),
  ];
  const stale = sources.filter((x) => x.dirty !== false || x.commit !== rev.commit || rev.dirty);
  const out = {
    generatedAt: new Date().toISOString(),
    provenance: {
      commit: rev.commit,
      dirty: rev.dirty,
      consistent: stale.length === 0,
      sources,
      node: process.version,
      prompts,
      roles,
    },
    targets,
    sets: {
      G: G && {
        date: G.date,
        commit: G.commit,
        dirty: G.dirty ?? null,
        cases: G.results.length,
        metrics: G.metrics,
        thresholds: G.thresholds,
        confusion: confusion(G.results, (r) => r.predicted),
      },
      M: M && {
        date: M.date,
        commit: M.commit,
        dirty: M.dirty ?? null,
        cases: M.results.length,
        metrics: M.metrics,
        thresholds: M.thresholds,
        byOperator: M.byOperator,
        confusion: confusion(M.results, (r) => r.predicted),
      },
      A: A && { date: A.date, commit: A.commit, dirty: A.dirty ?? null, metrics: A.metrics, inSample: true },
      CC: CC && {
        date: CC.date,
        commit: CC.commit,
        dirty: CC.dirty ?? null,
        catalog: CC.catalog,
        cases: {
          operator12: CC.levels.length,
          gold: CC.gold.length,
          invariance: CC.invariance.length,
          patches: CC.patches.length,
        },
        patchOutcomes: Object.fromEntries(
          ["verified", "rejected", "declined", "not_found"].map((k) => [
            k,
            CC.patches.filter((x) => x.status === k).length,
          ]),
        ),
        metrics: CC.metrics,
        thresholds: CC.thresholds,
      },
      I: I && {
        date: I.date,
        commit: I.commit,
        dirty: I.dirty ?? null,
        seed: I.seed,
        perOperator: I.perOperator,
        sources: I.sources,
        counts: I.counts,
        metrics: I.metrics,
        thresholds: I.thresholds,
        byOperator: I.byOperator,
        baseline: I.baseline,
      },
      R: R && {
        repos: R.repos,
        commits: R.commits,
        buggy: R.buggy,
        splits: R.splits,
        sanity: R.sanity,
        method: R.method,
      },
    },
    leaderboard,
    pairwise,
    judge: judge ?? {
      reportable: false,
      why: "0 of 60 human labels: judge-scored metrics stay unpublished",
      labeled: 0,
    },
    bakeoff: {
      status: "pending provider keys",
      command:
        "pnpm evals:ai --runner hosted --pin reviewer=<provider:model> --cassette record --state evals/runs/state-<model>.json",
      candidates: roles.reviewer ?? [],
    },
    heldout: read<Record<string, unknown>>(join(root, "evals", "heldout", "OPENED.json")) ?? null,
    failures: gallery,
    limits: parse(readFileSync(join(root, "evals", "notes", "limits.yaml"), "utf8")) ?? [],
  };
  const path = join(root, "evals", "published", "latest.json");
  writeFileSync(path, `${JSON.stringify(out, null, 1)}\n`);
  const met = targets.filter((t) => t.met === true).length;
  const missed = targets.filter((t) => t.met === false);
  console.log(`published ${path}`);
  console.log(
    `  targets: ${met} met, ${missed.length} missed, ${targets.length - met - missed.length} not measured yet`,
  );
  for (const t of missed) console.log(`  MISSED ${t.set} ${t.label}: ${t.value} (goal ${t.op} ${t.goal})`);
  console.log(
    `  leaderboard: ${leaderboard.map((l) => l.label).join(", ")}; failures: ${gallery.length} entries`,
  );
  if (stale.length > 0)
    console.warn(
      `  warning: not all from ${describeRevision(rev)}: ${stale
        .map(
          (x) =>
            `${x.source} (${x.dirty === null ? `${x.commit}, unrecorded` : describeRevision({ commit: x.commit, dirty: x.dirty })})`,
        )
        .join(", ")}. Rerun them on a clean tree before publishing.`,
    );
}

main();
