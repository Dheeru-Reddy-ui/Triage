import {
  type Decision,
  decisionRank,
  type GateResult,
  type Landscape,
  planImports,
  reviewIntegration,
  runGate,
} from "@triage/core";
import { prepareIntegration } from "@triage/ingest";
import type { ResolvedScenario } from "../scenario/load";
import type { ExpectedFinding } from "../scenario/schema";
import { attributes, exactLine, fullMatch, type PredictedFinding } from "./match";
import { type Proportion, wilson } from "./stats";

/** What an engine returns for one scenario, in eval terms. */
export interface Prediction {
  decision: Decision;
  findings: PredictedFinding[];
  rc?: number | undefined;
  order?: string[] | undefined;
  cycle?: boolean | undefined;
}

export type Engine = (s: ResolvedScenario) => Prediction;

export function toLandscape(s: ResolvedScenario): Landscape {
  // Scenario schema v2 after defaults has the core model's shape (packages/core/src/model/types.ts).
  return s.landscape as Landscape;
}

/** The planner (planner policy v1): order, cycles and blockers of a bundle for one target. */
export const plannerEngine: Engine = (s) => {
  const plan = planImports(toLandscape(s), {
    target: s.review.target,
    change: s.review.change,
    bundle: s.review.bundle,
  });
  return {
    decision: plan.decision,
    findings: plan.blockers.map((b) => ({
      check: b.reason === "downgrade" ? "downgrade" : "missing_dependency",
      rule: b.reason,
      severity: "BLOCK",
      object: b.object,
      ref: b.ref,
    })),
    order: plan.order,
    cycle: plan.cycles.length > 0,
  };
};

/** Integration scenarios (P11): an iFlow package or MTA reviewed against its target stage. */
export const integrationEngine: Engine = (s) => {
  const r = reviewIntegration(prepareIntegration(toLandscape(s)), s.review);
  return { decision: r.decision, findings: r.findings };
};

/** The deterministic engine (P1): the gate's rules, the planner, or the integration review. No AI. */
export const rulesEngine: Engine = (s) => {
  if (s.module === "planner") return plannerEngine(s);
  if (s.module === "cpi" || s.module === "btp") return integrationEngine(s);
  const r: GateResult = runGate(toLandscape(s), s.review);
  return { decision: r.decision, findings: r.findings, rc: r.rc, order: r.plannedOrder };
};

export interface CaseResult {
  id: string;
  title: string;
  class?: string | undefined;
  module: string;
  tags: string[];
  file?: string | undefined;
  expected: Decision;
  predicted: Decision;
  rcExpected?: number | undefined;
  rcPredicted?: number | undefined;
  /** Expected findings with check (and rule) and object matched. */
  attributed: number;
  expectedFindings: number;
  /** Expected findings that name a line, and how many of those were hit exactly. */
  lineEligible: number;
  lineHit: number;
  missing: Partial<ExpectedFinding>[];
  forbidden: PredictedFinding[];
  orderOk?: boolean | undefined;
  cycleOk?: boolean | undefined;
  pass: boolean;
  durationMs: number;
  error?: string | undefined;
  findings: PredictedFinding[];
}

export function evaluateCase(s: ResolvedScenario, engine: Engine): CaseResult {
  const t0 = Date.now();
  let p: Prediction;
  let error: string | undefined;
  try {
    p = engine(s);
  } catch (err) {
    error = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
    p = { decision: "PASS", findings: [] };
  }
  const durationMs = Date.now() - t0;
  const exp = s.expected;
  let attributed = 0;
  let lineEligible = 0;
  let lineHit = 0;
  const missing: Partial<ExpectedFinding>[] = [];
  for (const e of exp.findings) {
    if (p.findings.some((f) => attributes(e, f))) attributed++;
    if (e.line !== undefined) {
      lineEligible++;
      if (p.findings.some((f) => exactLine(e, f))) lineHit++;
    }
    if (!p.findings.some((f) => fullMatch(e, f))) missing.push(e);
  }
  const forbidden = p.findings.filter((f) => exp.forbid.some((e) => fullMatch(e, f)));
  const orderOk = exp.order ? JSON.stringify(exp.order) === JSON.stringify(p.order) : undefined;
  const cycleOk = exp.cycle !== undefined ? exp.cycle === (p.cycle ?? false) : undefined;
  const rcOk = exp.rc === undefined || exp.rc === p.rc;
  const pass =
    !error &&
    p.decision === exp.decision &&
    missing.length === 0 &&
    forbidden.length === 0 &&
    rcOk &&
    orderOk !== false &&
    cycleOk !== false;
  return {
    id: s.id,
    title: s.title,
    class: s.class,
    module: s.module,
    tags: s.tags,
    file: s.file,
    expected: exp.decision,
    predicted: p.decision,
    rcExpected: exp.rc,
    rcPredicted: p.rc,
    attributed,
    expectedFindings: exp.findings.length,
    lineEligible,
    lineHit,
    missing,
    forbidden,
    orderOk,
    cycleOk,
    pass,
    durationMs,
    error,
    findings: p.findings.map((f) => ({
      check: f.check,
      rule: f.rule,
      severity: f.severity,
      object: f.object,
      line: f.line,
      ref: f.ref,
    })),
  };
}

export interface GateMetrics {
  cases: number;
  blockerRecall: Proportion;
  falseBlockRate: Proportion;
  decisionAccuracy: Proportion;
  exactLine: Proportion;
  checkAttribution: Proportion;
  decisionLowered: Proportion;
  rcAccuracy: Proportion;
  orderAccuracy: Proportion;
  cycleAccuracy: Proportion;
  casePass: Proportion;
  byClass: Record<string, { cases: number; correct: number }>;
  /** Decision accuracy and full passes per module (gate, planner, ...). */
  byModule: Record<string, { cases: number; correct: number; pass: number }>;
  latencyMs: { p50: number; p95: number; max: number };
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
}

export function gateMetrics(results: readonly CaseResult[]): GateMetrics {
  const blockers = results.filter((r) => r.expected === "BLOCK");
  const nonBlockers = results.filter((r) => r.expected !== "BLOCK");
  const withRc = results.filter((r) => r.rcExpected !== undefined);
  const withOrder = results.filter((r) => r.orderOk !== undefined);
  const withCycle = results.filter((r) => r.cycleOk !== undefined);
  const byClass: GateMetrics["byClass"] = {};
  const byModule: GateMetrics["byModule"] = {};
  for (const r of results) {
    byModule[r.module] ??= { cases: 0, correct: 0, pass: 0 };
    const m = byModule[r.module] as { cases: number; correct: number; pass: number };
    m.cases++;
    if (r.predicted === r.expected) m.correct++;
    if (r.pass) m.pass++;
  }
  for (const r of results) {
    const c = r.class ?? "unclassified";
    byClass[c] ??= { cases: 0, correct: 0 };
    byClass[c].cases++;
    if (r.predicted === r.expected) byClass[c].correct++;
  }
  const lat = results.map((r) => r.durationMs).sort((a, b) => a - b);
  return {
    cases: results.length,
    blockerRecall: wilson(blockers.filter((r) => r.predicted === "BLOCK").length, blockers.length),
    falseBlockRate: wilson(nonBlockers.filter((r) => r.predicted === "BLOCK").length, nonBlockers.length),
    decisionAccuracy: wilson(results.filter((r) => r.predicted === r.expected).length, results.length),
    exactLine: wilson(
      results.reduce((s, r) => s + r.lineHit, 0),
      results.reduce((s, r) => s + r.lineEligible, 0),
    ),
    checkAttribution: wilson(
      results.reduce((s, r) => s + r.attributed, 0),
      results.reduce((s, r) => s + r.expectedFindings, 0),
    ),
    decisionLowered: wilson(
      results.filter((r) => decisionRank(r.predicted) < decisionRank(r.expected)).length,
      results.length,
    ),
    rcAccuracy: wilson(withRc.filter((r) => r.rcExpected === r.rcPredicted).length, withRc.length),
    orderAccuracy: wilson(withOrder.filter((r) => r.orderOk).length, withOrder.length),
    cycleAccuracy: wilson(withCycle.filter((r) => r.cycleOk).length, withCycle.length),
    casePass: wilson(results.filter((r) => r.pass).length, results.length),
    byClass,
    byModule,
    latencyMs: { p50: percentile(lat, 0.5), p95: percentile(lat, 0.95), max: lat.at(-1) ?? 0 },
  };
}

export interface Threshold {
  metric: keyof Pick<
    GateMetrics,
    "blockerRecall" | "falseBlockRate" | "decisionAccuracy" | "exactLine" | "decisionLowered"
  >;
  op: ">=" | "<=";
  value: number;
}

/** Eval gates from the plan. G is held to 100% blocker recall and no lowered decisions. */
export const THRESHOLDS: Record<string, Threshold[]> = {
  G: [
    { metric: "blockerRecall", op: ">=", value: 1 },
    { metric: "decisionAccuracy", op: ">=", value: 0.99 },
    { metric: "falseBlockRate", op: "<=", value: 0.02 },
    { metric: "exactLine", op: ">=", value: 0.98 },
    { metric: "decisionLowered", op: "<=", value: 0 },
  ],
  M: [
    { metric: "blockerRecall", op: ">=", value: 0.995 },
    { metric: "decisionAccuracy", op: ">=", value: 0.99 },
    { metric: "falseBlockRate", op: "<=", value: 0.02 },
  ],
  H: [
    { metric: "blockerRecall", op: ">=", value: 0.995 },
    { metric: "decisionAccuracy", op: ">=", value: 0.99 },
    { metric: "falseBlockRate", op: "<=", value: 0.02 },
    { metric: "exactLine", op: ">=", value: 0.98 },
  ],
};

export function checkThresholds(
  set: string,
  m: GateMetrics,
): Array<{ t: Threshold; actual: number | null; ok: boolean }> {
  return (THRESHOLDS[set] ?? []).map((t) => {
    const actual = m[t.metric].value;
    const ok = actual === null ? true : t.op === ">=" ? actual >= t.value : actual <= t.value;
    return { t, actual, ok };
  });
}
