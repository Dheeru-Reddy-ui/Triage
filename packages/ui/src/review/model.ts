/**
 * The review as the screens show it: the parts of the API's review outcome and trace events they
 * read. Kept here, not imported from the server packages, so the browser bundle stays small.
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
  /** A transport, an iFlow package or an MTA; reviews stored before P11 have none (a transport). */
  kind?: "transport" | "iflow" | "mta";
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
        title:
          data.kind === "iflow"
            ? `CPI rules: ${data.decision}`
            : data.kind === "mta"
              ? `MTA and contract diffs: ${data.decision}`
              : `14 checks: ${data.decision}, predicted RC ${data.rc}`,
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

/** What the evidence drawer shows: a deterministic finding or an AI finding, by index. */
export type Selected = { kind: "gate"; index: number } | { kind: "ai"; index: number };

export const RC_MEANING: Record<number, string> = {
  0: "imports cleanly",
  4: "imports with warnings",
  8: "activation errors: the import breaks objects in the target",
  12: "the import cannot run",
};

/** Why the validator dropped a citation, in words. */
export const CITATION_PROBLEM: Record<string, string> = {
  malformed: "not a valid citation",
  unknown_object: "names an object outside the change",
  out_of_range: "points past the end of the object",
  not_shown: "cites lines the agent was never shown",
  unknown_tool_result: "cites a tool result that does not exist",
  text_mismatch: "the cited lines don't mention what the claim names",
};

export const CITATION = /^([A-Z0-9]{4}:[A-Z0-9_/]+):(\d+)(?:-(\d+))?$/i;

/** The three most serious reasons: blocking first, deterministic before AI. */
export function topReasons(
  outcome: ReviewOutcome,
  limit = 3,
): Array<{ sel: Selected; severity: Severity; text: string }> {
  const ai = outcome.ai;
  return [
    ...outcome.gate.findings
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => f.severity !== "INFO")
      .map(({ f, i }) => ({
        sel: { kind: "gate" as const, index: i },
        severity: f.severity,
        text: `${f.message}${f.object ? ` (${f.object}${f.line ? `:${f.line}` : ""})` : ""}`,
      })),
    ...(ai.source === "agent"
      ? ai.findings.map((f, i) => ({
          sel: { kind: "ai" as const, index: i },
          severity: f.severity,
          text: f.message,
        }))
      : []),
  ]
    .sort((a, b) => Number(b.severity === "BLOCK") - Number(a.severity === "BLOCK"))
    .slice(0, limit);
}

/** New-side lines around `from`–`to` of one object's diff, for the evidence drawer. */
export function codeAround(
  outcome: ReviewOutcome,
  object: string | undefined,
  from: number,
  to = from,
): DiffLine[] {
  const diff = outcome.diffs.find((d) => d.object === object);
  if (!diff) return [];
  return diff.lines.filter((l) => l.newLine !== undefined && l.newLine >= from - 2 && l.newLine <= to + 2);
}

/** Long diffs keep changed and marked lines with `context` lines around them; the rest folds. */
export function visibleLines(
  lines: DiffLine[],
  marked: Map<number, unknown>,
  context = 3,
): Array<DiffLine | "gap"> {
  if (lines.length <= 120) return lines;
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (l.op === " " && !(l.newLine && marked.has(l.newLine))) return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep.add(k);
  });
  const out: Array<DiffLine | "gap"> = [];
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (last >= 0 && i !== last + 1) out.push("gap");
    out.push(lines[i] as DiffLine);
    last = i;
  }
  return out;
}

export const sameSelection = (a: Selected | undefined, b: Selected) =>
  a?.kind === b.kind && a.index === b.index;
