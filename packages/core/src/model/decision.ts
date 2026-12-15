import type { Decision, Finding, Severity } from "./types";

const DECISION_RANK: Record<Decision, number> = { PASS: 0, WARN: 1, BLOCK: 2 };
const SEVERITY_RANK: Record<Severity, number> = { INFO: 0, WARN: 1, BLOCK: 2 };

export function decisionRank(d: Decision): number {
  return DECISION_RANK[d];
}

export function severityRank(s: Severity): number {
  return SEVERITY_RANK[s];
}

/** The higher of two decisions: BLOCK > WARN > PASS. */
export function maxDecision(a: Decision, b: Decision): Decision {
  return DECISION_RANK[a] >= DECISION_RANK[b] ? a : b;
}

export function severityToDecision(s: Severity): Decision {
  return s === "INFO" ? "PASS" : s;
}

/** Policy v1: the rules decision is the highest severity among the findings; INFO never counts. */
export function decide(findings: readonly Pick<Finding, "severity">[]): Decision {
  let d: Decision = "PASS";
  for (const f of findings) d = maxDecision(d, severityToDecision(f.severity));
  return d;
}
