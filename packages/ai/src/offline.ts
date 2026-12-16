import type { GateDecision } from "./merge";

/**
 * The offline floor (plan D.6 point 11). When every provider is down or out of budget, the
 * deterministic gate still decides; this writes its explanation from a template instead of a
 * model, and the UI shows the banner. The types are the structural subset of core's GateResult,
 * so a gate result passes as is.
 */

export const OFFLINE_BANNER = "AI explanation unavailable, decision unaffected";

export interface GateFindingLike {
  check: string;
  severity: "INFO" | "WARN" | "BLOCK";
  object?: string | undefined;
  line?: number | undefined;
  message: string;
}

export interface GateResultLike {
  change: string;
  target: string;
  decision: GateDecision;
  findings: readonly GateFindingLike[];
}

export interface OfflineExplanation {
  source: "offline";
  decision: GateDecision;
  banner: string;
  summary: string;
  /** One line per finding that drives the decision, most severe first, at most ten. */
  points: string[];
  /** Why no model answered, from the router (for the trace, not the headline). */
  reason?: string | undefined;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function where(f: GateFindingLike): string {
  if (!f.object) return "";
  return f.line ? ` (${f.object}, line ${f.line})` : ` (${f.object})`;
}

export function offlineExplanation(gate: GateResultLike, reason?: string): OfflineExplanation {
  const blocks = gate.findings.filter((f) => f.severity === "BLOCK");
  const warns = gate.findings.filter((f) => f.severity === "WARN");
  const checks = (list: readonly GateFindingLike[]) => [...new Set(list.map((f) => f.check))].join(", ");
  let summary: string;
  if (gate.decision === "BLOCK")
    summary = `${gate.change} is blocked for ${gate.target}: ${plural(blocks.length, "blocking finding")} from ${checks(blocks)}.`;
  else if (gate.decision === "WARN")
    summary = `${gate.change} may go to ${gate.target} with care: ${plural(warns.length, "warning")} from ${checks(warns)}.`;
  else summary = `${gate.change} passed every deterministic check for ${gate.target}.`;
  const driving = [...blocks, ...warns].slice(0, 10);
  return {
    source: "offline",
    decision: gate.decision,
    banner: OFFLINE_BANNER,
    summary,
    points: driving.map((f) => `${f.severity} ${f.check}: ${f.message}${where(f)}`),
    ...(reason ? { reason } : {}),
  };
}
