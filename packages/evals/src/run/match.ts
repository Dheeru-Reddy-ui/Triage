import type { ExpectedFinding } from "../scenario/schema";

/** The parts of a predicted finding the metrics compare. */
export interface PredictedFinding {
  check: string;
  rule?: string | undefined;
  severity: string;
  object?: string | undefined;
  line?: number | undefined;
  ref?: string | undefined;
}

function lineSet(e: Partial<ExpectedFinding>): number[] | undefined {
  if (e.line === undefined) return undefined;
  return Array.isArray(e.line) ? e.line : [e.line];
}

/** Same check, same rule when given, same object when given. */
export function attributes(e: Partial<ExpectedFinding>, p: PredictedFinding): boolean {
  if (e.check !== undefined && ![e.check].flat().some((c) => c === p.check)) return false;
  if (e.rule !== undefined && e.rule !== p.rule) return false;
  if (e.object !== undefined && e.object !== p.object) return false;
  return true;
}

/** Attribution plus a line in the expected line set. */
export function exactLine(e: Partial<ExpectedFinding>, p: PredictedFinding): boolean {
  const lines = lineSet(e);
  if (!lines) return false;
  return attributes(e, p) && p.line !== undefined && lines.includes(p.line);
}

/** Full match used for case-level pass/fail: attribution, line, ref and severity when given. */
export function fullMatch(e: Partial<ExpectedFinding>, p: PredictedFinding): boolean {
  if (!attributes(e, p)) return false;
  const lines = lineSet(e);
  if (lines && (p.line === undefined || !lines.includes(p.line))) return false;
  if (e.ref !== undefined && e.ref !== p.ref) return false;
  if (e.severity !== undefined && e.severity !== p.severity) return false;
  return true;
}

export { lineSet };
