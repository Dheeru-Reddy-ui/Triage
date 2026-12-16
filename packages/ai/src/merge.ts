import type { AiFindingT, ReviewAnswerT, VerificationT } from "./schemas";

/**
 * The merge rule (plan D.6). The AI can raise severity but never lower it, and an AI-only BLOCK
 * counts only when a verifier from another lab agrees and every citation checks out against the
 * evidence. Otherwise the change gets a WARN and a human review.
 *
 *   needsVerify  = ai.decision === "BLOCK" && rules.decision !== "BLOCK"
 *   aiBlockCounts = !needsVerify || (verifier.agrees && ai.citations.every(isValidated))
 *   final        = maxSeverity(rules.decision, aiBlockCounts ? ai.decision : "WARN")
 *   needsHuman   = needsVerify && !aiBlockCounts
 */

export type GateDecision = "PASS" | "WARN" | "BLOCK";

const RANK: Record<GateDecision, number> = { PASS: 0, WARN: 1, BLOCK: 2 };

export function maxSeverity(a: GateDecision, b: GateDecision): GateDecision {
  return RANK[a] >= RANK[b] ? a : b;
}

/** What a citation may point at: lines of reviewed objects, and the IDs of tool results. */
export interface Evidence {
  /** Object key (TYPE:NAME) to its source line count in the reviewed version. */
  lines: ReadonlyMap<string, number>;
  toolResults: ReadonlySet<string>;
}

export function isValidated(citation: string, evidence: Evidence): boolean {
  if (citation.startsWith("tool:")) return evidence.toolResults.has(citation.slice(5));
  const m = /^([A-Z0-9]{4}):([A-Z0-9_/]+):(\d+)(?:-(\d+))?$/i.exec(citation);
  if (!m) return false;
  const total = evidence.lines.get(`${(m[1] as string).toUpperCase()}:${(m[2] as string).toUpperCase()}`);
  if (total === undefined) return false;
  const from = Number(m[3]);
  const to = m[4] ? Number(m[4]) : from;
  return from >= 1 && to >= from && to <= total;
}

export interface MergeInput {
  rules: { decision: GateDecision };
  ai?: Pick<ReviewAnswerT, "decision" | "findings"> | undefined;
  verifier?: Pick<VerificationT, "agrees"> | undefined;
  evidence: Evidence;
  /**
   * The citation validator (D.6 point 4), which re-reads the cited text for each claim. Without one,
   * a citation holds when the cited lines exist in a reviewed object or the tool result exists.
   */
  validate?: ((citation: string, finding: AiFindingT) => boolean) | undefined;
  /**
   * The answer's confidence is under the calibrated threshold (D.6 point 9): the AI raises nothing
   * and, unless the rules already block, a human reviews.
   */
  abstained?: boolean | undefined;
}

export interface MergeResult {
  decision: GateDecision;
  needsVerify: boolean;
  aiBlockCounts: boolean;
  needsHuman: boolean;
  /** Citations the evidence doesn't support, for the review's trace. */
  unvalidated: string[];
  /** How the decision came about, one line for the UI. */
  basis: string;
}

export function merge(input: MergeInput): MergeResult {
  const rules = input.rules.decision;
  const ai = input.ai;
  if (!ai)
    return {
      decision: rules,
      needsVerify: false,
      aiBlockCounts: false,
      needsHuman: false,
      unvalidated: [],
      basis: "deterministic checks only (no AI answer)",
    };
  if (input.abstained) {
    const needsHuman = rules !== "BLOCK";
    return {
      decision: rules,
      needsVerify: false,
      aiBlockCounts: false,
      needsHuman,
      unvalidated: [],
      basis: needsHuman
        ? `AI abstained (low confidence): deterministic ${rules}, needs a human`
        : "deterministic BLOCK; the AI abstained (low confidence)",
    };
  }
  const valid = input.validate ?? ((c: string) => isValidated(c, input.evidence));
  const unvalidated = ai.findings.flatMap((f) => f.citations.filter((c) => !valid(c, f)));
  const needsVerify = ai.decision === "BLOCK" && rules !== "BLOCK";
  const aiBlockCounts = !needsVerify || (input.verifier?.agrees === true && unvalidated.length === 0);
  const decision = maxSeverity(rules, aiBlockCounts ? ai.decision : "WARN");
  const needsHuman = needsVerify && !aiBlockCounts;
  let basis: string;
  if (!needsVerify)
    basis = RANK[ai.decision] > RANK[rules] ? `AI raised ${rules} to ${decision}` : `deterministic ${rules}`;
  else if (aiBlockCounts) basis = "AI BLOCK confirmed by a verifier from another lab, citations checked";
  else if (input.verifier?.agrees !== true)
    basis = "AI BLOCK not confirmed by the verifier: WARN, needs a human";
  else
    basis = `AI BLOCK has ${unvalidated.length} citation(s) the evidence doesn't support: WARN, needs a human`;
  return { decision, needsVerify, aiBlockCounts, needsHuman, unvalidated, basis };
}
