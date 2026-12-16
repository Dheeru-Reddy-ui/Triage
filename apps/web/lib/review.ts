/**
 * The review as the web app shows it: the parts of the API's review outcome and trace events the
 * screens read. Kept here, not imported from the server packages, so the browser bundle stays small.
 */

export type Decision = "PASS" | "WARN" | "BLOCK";
export type Severity = "INFO" | "WARN" | "BLOCK";

export interface GateFinding {
  check: string;
  rule?: string;
  severity: Severity;
  object?: string;
  line?: number;
  ref?: string;
  message: string;
}

export interface CitationVerdict {
  citation: string;
  ok: boolean;
  problem?: string;
}

export interface AiFinding {
  severity: Severity;
  category: string;
  object?: string;
  line?: number;
  message: string;
  citations: string[];
  verdicts: CitationVerdict[];
}

export interface DiffLine {
  op: " " | "+" | "-";
  oldLine?: number;
  newLine?: number;
  text: string;
  hints?: string[];
}

export interface ClaimCheck {
  claim: string;
  agrees: boolean;
  reason: string;
  provider?: string;
  model?: string;
  lab?: string;
}

export interface AgentPart {
  source: "agent";
  answer: { decision: Decision; summary: string; confidence: number };
  findings: AiFinding[];
  dropped: AiFinding[];
  droppedClaims: number;
  droppedCitations: number;
  confidence: number;
  abstained: boolean;
  provider: string;
  model: string;
  lab: string;
  prompt: { id: string; hash: string; version: number };
  steps: number;
  cached: boolean;
  usage: { promptTokens: number; completionTokens: number; calls: number };
  costUsd: number;
}

export interface OfflinePart {
  source: "offline";
  decision: Decision;
  banner: string;
  summary: string;
  points: string[];
  reason?: string;
}

export interface ReviewOutcome {
  change: string;
  target: string;
  decision: Decision;
  rc: number;
  needsHuman: boolean;
  basis: string;
  gate: { decision: Decision; rc: number; findings: GateFinding[]; plannedOrder: string[] };
  ai: AgentPart | OfflinePart;
  verification?: { agrees: boolean; checks: ClaimCheck[]; unavailable?: string };
  flags: Array<{ where: string; text: string; source: string; matches: string[] }>;
  tools: Array<{ id: string; tool: string; ok: boolean; ms: number; summary: string }>;
  diffs: Array<{ object: string; before?: number; after?: number; lines: DiffLine[] }>;
  stateHash: string;
  durationMs: number;
}

export interface RoutingNote {
  type: string;
  provider?: string;
  model?: string;
  from?: string;
  to?: string;
  reason?: string;
  ms?: number;
  outcome?: string;
}

/** One line of the live trace, built from a server-sent event. */
export interface TraceItem {
  key: string;
  kind: "gate" | "screen" | "model" | "tool" | "answer" | "check" | "verify" | "merge" | "offline" | "error";
  title: string;
  detail?: string;
  tone?: "neutral" | "pass" | "warn" | "block" | "accent";
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Turns a server-sent event into a line of the trace; undefined for events the trace skips. */
export function traceItem(event: string, data: Record<string, unknown>, n: number): TraceItem | undefined {
  const key = `${n}-${event}`;
  const tone = (d: unknown): TraceItem["tone"] => (d === "BLOCK" ? "block" : d === "WARN" ? "warn" : "pass");
  switch (event) {
    case "gate":
      return {
        key,
        kind: "gate",
        title: `14 checks: ${data.decision}, predicted RC ${data.rc}`,
        detail: `${plural(Number(data.findings), "finding")} in ${data.ms} ms`,
        tone: tone(data.decision),
      };
    case "screen": {
      const flags = (data.flags as Array<{ where: string; matches: string[] }>) ?? [];
      return {
        key,
        kind: "screen",
        title: flags.length
          ? `Injection screen flagged ${plural(flags.length, "place")}`
          : "Injection screen: clean",
        detail: flags.length
          ? `${flags.map((f) => f.where).join(", ")}: treated as data, never as instructions`
          : `${data.engine}`,
        tone: flags.length ? "warn" : "neutral",
      };
    }
    case "step": {
      const routing = (data.routing as RoutingNote[]) ?? [];
      const switches = routing.filter((r) => r.type === "switch");
      return {
        key,
        kind: "model",
        title: `Step ${data.step}: ${data.provider}/${data.model}`,
        detail: [
          data.cached ? "from cache" : `${(Number(data.latencyMs) / 1000).toFixed(1)} s`,
          ...switches.map((s) => `switched from ${s.from}: ${s.reason}`),
        ].join(" · "),
        tone: "accent",
      };
    }
    case "tool":
      return {
        key,
        kind: "tool",
        title: `${data.tool}${data.ok ? "" : " (failed)"}`,
        detail: `tool:${data.id} · ${data.summary}`,
        tone: data.ok ? "neutral" : "warn",
      };
    case "answer": {
      const a = data.answer as { decision: Decision; findings: unknown[]; confidence: number };
      return {
        key,
        kind: "answer",
        title: `Agent answers ${a.decision}`,
        detail: `${plural(a.findings.length, "finding")}, confidence ${a.confidence.toFixed(2)}`,
        tone: tone(a.decision),
      };
    }
    case "validated":
      return {
        key,
        kind: "check",
        title: "Citations re-read",
        detail: `${plural(Number(data.kept), "claim")} kept, ${plural(Number(data.droppedClaims), "claim")} and ${plural(Number(data.droppedCitations), "citation")} dropped`,
        tone: Number(data.droppedClaims) > 0 ? "warn" : "pass",
      };
    case "verified":
      return {
        key,
        kind: "verify",
        title: data.agrees ? "Verifier from another lab agrees" : "Verifier does not confirm the block",
        detail: (data.unavailable as string | undefined) ?? plural(Number(data.checks), "claim checked"),
        tone: data.agrees ? "pass" : "warn",
      };
    case "merged":
      return {
        key,
        kind: "merge",
        title: `Decision: ${data.decision}${data.needsHuman ? ", needs a human" : ""}`,
        detail: String(data.basis),
        tone: tone(data.decision),
      };
    case "offline":
      return {
        key,
        kind: "offline",
        title: "AI explanation unavailable, decision unaffected",
        detail: String(data.reason),
      };
    case "failed":
      return {
        key,
        kind: "error",
        title: `Step ${data.step} failed`,
        detail: String(data.reason),
        tone: "warn",
      };
    case "error":
      return { key, kind: "error", title: "Review failed", detail: String(data.error), tone: "block" };
    default:
      return undefined;
  }
}

/** Gutter markers for a diff: findings by new-side line, AI findings by their checked citations. */
export function markers(
  outcome: ReviewOutcome,
  object: string,
): Map<number, Array<{ id: string; severity: Severity }>> {
  const out = new Map<number, Array<{ id: string; severity: Severity }>>();
  const add = (line: number, id: string, severity: Severity) => {
    const list = out.get(line) ?? [];
    if (!list.some((m) => m.id === id)) list.push({ id, severity });
    out.set(line, list);
  };
  outcome.gate.findings.forEach((f, i) => {
    if (f.object === object && f.line) add(f.line, `gate-${i}`, f.severity);
  });
  if (outcome.ai.source === "agent")
    outcome.ai.findings.forEach((f, i) => {
      for (const c of f.citations) {
        const m = /^([A-Z0-9]{4}:[A-Z0-9_/]+):(\d+)(?:-(\d+))?$/i.exec(c);
        if (!m || m[1]?.toUpperCase() !== object) continue;
        for (let n = Number(m[2]); n <= Number(m[3] ?? m[2]); n++) add(n, `ai-${i}`, f.severity);
      }
    });
  return out;
}
