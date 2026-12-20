import { prng } from "../run/stats";

/**
 * Set I (plan P11): mutations of real integration content, each labelled by its operator. A
 * breaking mutation must block (or, for the CPI rules that warn, warn) with the right rule at the
 * right place; a risky one must warn; a harmless one must pass. Labels come from the operator and a
 * reading of the source that doesn't use the code under test.
 */

export type Decision = "PASS" | "WARN" | "BLOCK";
export type Family = "contract" | "cpi" | "mta";
export type CaseKind = "breaking" | "risky" | "harmless";

export interface Expected {
  decision: Decision;
  /** Rules, any of which at `ref` names the change exactly. Empty for a harmless mutation. */
  rules: string[];
  /** Where: `Service:EntitySet.property`, `adapter:MessageFlow_3`, `resources/x/service`, … */
  ref?: string | undefined;
  /** Line, for a mutation inside a script. */
  line?: number | undefined;
}

export interface CaseResult {
  id: string;
  family: Family;
  op: string;
  kind: CaseKind;
  source: string;
  site: string;
  expected: Expected;
  decision: Decision | "ERROR";
  /** The decision is the expected one. */
  correct: boolean;
  /** The expected rule fired at the expected place (and line). True for a correct harmless case. */
  exact: boolean;
  /** What the code under test reported that the original didn't: `rule@ref`, a few. */
  found: string[];
  error?: string | undefined;
}

export const I_SEED = 20261220;
/** Mutations per operator and source. */
export const I_PER_OPERATOR = 20;

export function hashOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A fixed sample of `n` items: the same seed and salt give the same items. */
export function sample<T>(items: readonly T[], n: number, salt: string, seed = I_SEED): T[] {
  const a = [...items];
  const rnd = prng(seed ^ hashOf(salt));
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a.slice(0, n);
}

export const worst = (severities: Iterable<string>): Decision => {
  let d: Decision = "PASS";
  for (const s of severities) {
    if (s === "BLOCK") return "BLOCK";
    if (s === "WARN") d = "WARN";
  }
  return d;
};

/** A change's place matches the expected one: the same, or a part of it (`Set.prop` in `Set`). */
export function placeMatches(found: string | undefined, expected: string | undefined): boolean {
  if (expected === undefined) return true;
  if (found === undefined) return false;
  return (
    found === expected ||
    found.startsWith(`${expected}.`) ||
    found.startsWith(`${expected}_`) ||
    found.startsWith(`${expected}(`)
  );
}

export const splice = (s: string, start: number, end: number, insert = "") =>
  s.slice(0, start) + insert + s.slice(end);
