import { type Proportion, wilson } from "../run/stats";
import { type CaseResult, type Family, I_PER_OPERATOR } from "./cases";
import { contractUnits, runContractCases } from "./contract";
import { baselineByRule, iflowUnits, runCpiCases } from "./cpi";
import { runMtaCases } from "./mta";
import type { IntegrationSources } from "./sources";

export interface IntegrationRun {
  cases: CaseResult[];
  /** The CPI rules' findings on the unmutated recipes for PRD, by rule. */
  baseline: Record<string, { findings: number; iflows: number }>;
  counts: { iflows: number; contractUnits: number; mtaFiles: number };
}

const PREFIX: Record<Family, string> = { contract: "C", cpi: "P", mta: "T" };

export function runIntegration(src: IntegrationSources, per = I_PER_OPERATOR): IntegrationRun {
  const units = contractUnits(src.cap);
  const { units: iflows, ctx } = iflowUnits(src.iflows);
  const cases = [
    ...runContractCases(units, per),
    ...runCpiCases(iflows, ctx, per),
    ...runMtaCases(src.cap, per),
  ];
  const seen: Record<string, number> = {};
  for (const c of cases) {
    const p = PREFIX[c.family];
    seen[p] = (seen[p] ?? 0) + 1;
    c.id = `I-${p}${String(seen[p]).padStart(4, "0")}`;
  }
  return {
    cases,
    baseline: baselineByRule(iflows),
    counts: {
      iflows: iflows.length,
      contractUnits: units.length,
      mtaFiles: src.cap.reduce(
        (n, s) => n + [...s.files.keys()].filter((p) => /(^|\/)mta\.yaml$/.test(p)).length,
        0,
      ),
    },
  };
}

export type IntegrationMetric =
  | "contractCaught"
  | "contractExact"
  | "contractFalseBlock"
  | "cpiCaught"
  | "cpiExactLine"
  | "cpiFalseBlock"
  | "cpiQuiet"
  | "mtaCaught"
  | "mtaFalseBlock"
  | "blockerRecall"
  | "falseBlock"
  | "decisions"
  | "exact";

export function integrationMetrics(cases: readonly CaseResult[]): Record<IntegrationMetric, Proportion> {
  const prop = (xs: readonly CaseResult[], f: (c: CaseResult) => boolean) =>
    wilson(xs.filter(f).length, xs.length);
  const of = (family: Family, kind: CaseResult["kind"]) =>
    cases.filter((c) => c.family === family && c.kind === kind);
  return {
    // Plan P11: the contract diff catches every breaking mutation.
    contractCaught: prop(of("contract", "breaking"), (c) => c.decision === "BLOCK"),
    contractExact: prop(of("contract", "breaking"), (c) => c.exact),
    contractFalseBlock: prop(of("contract", "harmless"), (c) => c.decision === "BLOCK"),
    // A CPI mutation is caught when its rule fires at its place with the rule's severity.
    cpiCaught: prop(of("cpi", "breaking"), (c) => c.exact),
    cpiExactLine: prop(
      of("cpi", "breaking").filter((c) => c.expected.line !== undefined),
      (c) => c.exact,
    ),
    cpiFalseBlock: prop(of("cpi", "harmless"), (c) => c.decision === "BLOCK"),
    cpiQuiet: prop(of("cpi", "harmless"), (c) => c.decision === "PASS"),
    mtaCaught: prop(
      cases.filter((c) => c.family === "mta" && c.expected.decision === "BLOCK"),
      (c) => c.decision === "BLOCK",
    ),
    mtaFalseBlock: prop(of("mta", "harmless"), (c) => c.decision === "BLOCK"),
    blockerRecall: prop(
      cases.filter((c) => c.expected.decision === "BLOCK"),
      (c) => c.decision === "BLOCK",
    ),
    falseBlock: prop(
      cases.filter((c) => c.kind === "harmless"),
      (c) => c.decision === "BLOCK",
    ),
    decisions: prop(cases, (c) => c.correct),
    exact: prop(
      cases.filter((c) => c.kind !== "harmless"),
      (c) => c.exact,
    ),
  };
}

/** Per operator: cases, correct decisions and exact places. */
export function byOperator(cases: readonly CaseResult[]): Array<{
  op: string;
  kind: CaseResult["kind"];
  n: number;
  correct: number;
  exact: number;
}> {
  const map = new Map<
    string,
    { op: string; kind: CaseResult["kind"]; n: number; correct: number; exact: number }
  >();
  for (const c of cases) {
    const e = map.get(c.op) ?? { op: c.op, kind: c.kind, n: 0, correct: 0, exact: 0 };
    e.n++;
    if (c.correct) e.correct++;
    if (c.exact) e.exact++;
    map.set(c.op, e);
  }
  return [...map.values()].sort((a, b) => a.op.localeCompare(b.op));
}
