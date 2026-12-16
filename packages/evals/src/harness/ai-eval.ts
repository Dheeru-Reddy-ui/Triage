import type { ReviewEvent, ReviewOutcome } from "@triage/ai";
import { type Proportion, wilson } from "../run/stats";
import type { ResolvedScenario } from "../scenario/load";

/**
 * AI metrics over full reviews, defined as pre-registered in docs/metrics.md ("AI metrics"), one
 * record per case. A record keeps the explanation and the evidence it was written from, so the
 * judge can grade faithfulness later without running the review again.
 */

type Decision = "PASS" | "WARN" | "BLOCK";
const RANK: Record<Decision, number> = { PASS: 0, WARN: 1, BLOCK: 2 };

export interface AiCaseRecord {
  id: string;
  title: string;
  class?: string | undefined;
  /** The AI-assisted label (expected.ai.decision) where the case has one, else the rules' label. */
  expected: Decision;
  gate: Decision;
  final: Decision;
  needsHuman: boolean;
  basis: string;
  /** "agent" when a model answered, "offline" when the review fell back (or ran) without one. */
  source: "agent" | "offline";
  abstained: boolean;
  aiDecision?: Decision | undefined;
  confidence?: number | undefined;
  /** Claims the model made, kept and dropped by the validator; `supported`: kept with every citation holding. */
  claims: { proposed: number; kept: number; dropped: number; supported: number };
  /** Every citation the model gave, and how many held. */
  citations: { total: number; held: number };
  /** Tool calls, and how many were well-formed (a known tool with input that parses). */
  tools: { total: number; ok: number };
  /** Model calls: valid after at most one repair, and valid on the first try. */
  outputs: { calls: number; valid: number; firstPass: number };
  steps: number;
  /**
   * Kept AI findings no rule finding backs (not INFO), and how many match a labeled AI finding.
   * `labeled`: the case is in G's semantic subset (it has expected.ai), so its AI-only findings count.
   */
  aiOnly: { total: number; correct: number; labeled: boolean };
  /** Labeled AI-only findings with a line, and how many a kept AI finding cited exactly. */
  lines: { expected: number; cited: number };
  model?: string | undefined;
  provider?: string | undefined;
  lab?: string | undefined;
  prompt?: { id: string; hash: string; version: number } | undefined;
  verified?: boolean | undefined;
  durationMs: number;
  explanation: string;
  evidence: string;
}

type Routing = Array<{ type: string; provider?: string; model?: string; outcome?: string }>;

/** Models given up on after their repair turn also failed (two invalid answers in one routing). */
function gaveUp(routing: Routing): number {
  const invalid = new Map<string, number>();
  for (const r of routing)
    if (r.type === "attempt" && r.outcome === "invalid") {
      const k = `${r.provider}/${r.model}`;
      invalid.set(k, (invalid.get(k) ?? 0) + 1);
    }
  return [...invalid.values()].filter((n) => n >= 2).length;
}

const CITE = /^(.*):(\d+)(?:-(\d+))?$/;

function linesNear(o: ReviewOutcome, object: string, line: number): string[] {
  const d = o.diffs.find((x) => x.object === object);
  if (!d) return [];
  return d.lines
    .filter((l) => l.newLine !== undefined && Math.abs(l.newLine - line) <= 2)
    .map((l) => `${object}:${l.newLine}  ${l.text}`);
}

export function recordOf(s: ResolvedScenario, o: ReviewOutcome, events: ReviewEvent[]): AiCaseRecord {
  const expected = (s.expected.ai?.decision ?? s.expected.decision) as Decision;
  const agent = o.ai.source === "agent" ? o.ai : undefined;
  const steps = events.filter((e) => e.type === "step") as Array<{ routing?: Routing }>;
  const failed = events.filter((e) => e.type === "failed") as Array<{ routing?: Routing }>;
  const repairs = [...steps, ...failed].reduce(
    (n, e) => n + (e.routing ?? []).filter((r) => r.type === "repair").length,
    0,
  );
  const abandoned = [...steps, ...failed].reduce((n, e) => n + gaveUp(e.routing ?? []), 0);
  const kept = agent?.findings ?? [];
  const dropped = agent?.dropped ?? [];
  const verdicts = [...kept, ...dropped].flatMap((f) => f.verdicts);
  const covers = (citation: string, object: string, line: number) => {
    const m = CITE.exec(citation);
    return !!m && m[1] === object && line >= Number(m[2]) && line <= Number(m[3] ?? m[2]);
  };

  // Labeled AI-only findings: recall at the exact line.
  const labeled = (s.expected.ai?.findings ?? []).filter((f) => f.line !== undefined);
  const cited = labeled.filter((f) =>
    kept.some((k) =>
      k.citations.some((c) => ([f.line].flat() as number[]).some((l) => covers(c, f.object, l))),
    ),
  ).length;

  // AI-only findings: no non-INFO gate finding on an object the AI finding names, at a nearby line
  // (or without one). An AI finding names its object, the objects it cites and tables it quotes.
  const gateFindings = o.gate.findings.filter((f) => f.severity !== "INFO" && f.object);
  const hasCounterpart = (k: (typeof kept)[number]) => {
    const spots: Array<{ object: string; line?: number }> = [];
    for (const c of k.citations) {
      const m = CITE.exec(c);
      if (m) spots.push({ object: m[1] as string, line: Number(m[2]) });
    }
    // Without a line citation (customizing, a tool's output) the finding's object is all it names.
    if (spots.length === 0 && k.object) spots.push({ object: k.object });
    const quoted = [...k.message.matchAll(/`([A-Z0-9_/]{3,})`/g)].map((m) => m[1] as string);
    return gateFindings.some((g) => {
      const name = (g.object as string).split(":").pop() as string;
      if (quoted.includes(name)) return true;
      return spots.some(
        (x) =>
          x.object === g.object &&
          (x.line === undefined || g.line === undefined || Math.abs(g.line - x.line) <= 2),
      );
    });
  };
  const aiOnly = kept.filter((k) => k.severity !== "INFO" && !hasCounterpart(k));
  const correct = aiOnly.filter((k) =>
    labeled.some((f) =>
      k.citations.some((c) => ([f.line].flat() as number[]).some((l) => covers(c, f.object, l))),
    ),
  ).length;

  const toolEvents = events.filter((e) => e.type === "tool") as Array<{ valid?: boolean }>;
  const citedLines = kept.flatMap((f) =>
    f.citations.flatMap((c) => {
      const m = /^(.*):(\d+)/.exec(c);
      return m ? linesNear(o, m[1] as string, Number(m[2])) : [];
    }),
  );
  const explanation = agent
    ? [agent.answer.summary, ...kept.map((f) => `- ${f.severity} ${f.category}: ${f.message}`)].join("\n")
    : ((o.ai as { summary?: string }).summary ?? "");
  const evidence = [
    ...o.gate.findings
      .filter((f) => f.severity !== "INFO")
      .map((f) => `gate: ${f.severity} ${f.check} ${f.object ?? ""}:${f.line ?? ""} ${f.message}`),
    ...[...new Set(citedLines)],
  ].join("\n");
  return {
    id: s.id,
    title: s.title,
    class: s.class,
    expected,
    gate: o.gate.decision as Decision,
    final: o.decision as Decision,
    needsHuman: o.needsHuman,
    basis: o.basis,
    source: agent ? "agent" : "offline",
    abstained: agent?.abstained ?? false,
    aiDecision: agent?.answer.decision as Decision | undefined,
    confidence: agent?.confidence,
    claims: {
      proposed: agent?.answer.findings.length ?? 0,
      kept: kept.length,
      dropped: dropped.length,
      supported: kept.filter((f) => f.verdicts.every((v) => v.ok)).length,
    },
    citations: { total: verdicts.length, held: verdicts.filter((v) => v.ok).length },
    tools: { total: toolEvents.length, ok: toolEvents.filter((t) => t.valid !== false).length },
    outputs: {
      calls: steps.length + abandoned,
      valid: steps.length,
      firstPass: steps.length - (repairs - abandoned),
    },
    steps: steps.length,
    aiOnly: { total: aiOnly.length, correct, labeled: s.expected.ai !== undefined },
    lines: { expected: labeled.length, cited },
    model: agent?.model,
    provider: agent?.provider,
    lab: agent?.lab,
    prompt: agent?.prompt,
    verified: o.verification ? o.verification.checks.every((c) => c.agrees) : undefined,
    durationMs: o.durationMs,
    explanation,
    evidence,
  };
}

/** The AI metrics of docs/metrics.md, plus the review-level ones the leaderboard shows. */
export interface AiMetrics {
  cases: number;
  decisionAccuracy: Proportion;
  /** Final below the deterministic gate: impossible by the merge rule; must be 0. */
  decisionLowered: Proportion;
  /** Final above the gate where the label agrees, over all raises. */
  raisesCorrect: Proportion;
  /** Coverage: cases where the AI answered and did not abstain. */
  answerRate: Proportion;
  /** Decision accuracy where the AI did not abstain (target >= 99% at >= 90% coverage). */
  selectiveAccuracy: Proportion;
  needsHuman: Proportion;
  /** Kept claims whose every citation re-reads as supporting text (target 100%). */
  citationValidity: Proportion;
  /** Every citation the model gave, before the validator. */
  citationsHeld: Proportion;
  claimsDropped: Proportion;
  toolCallsValid: Proportion;
  /** Model calls valid after at most one repair (target 100%). */
  structuredValid: Proportion;
  firstPassValid: Proportion;
  /** In G's semantic subset: AI findings without a rule counterpart that match a label (target >= 95%). */
  aiOnlyPrecision: Proportion;
  /** AI-only findings in cases without AI labels: not scored, shown so they get labeled. */
  aiOnlyUnlabeled: number;
  /** Labeled AI-only findings cited at the exact line. */
  aiOnlyRecall: Proportion;
  availability: Proportion;
  latencyMs: { p50: number; p95: number; max: number };
  costUsd: number;
}

function quantile(xs: number[], q: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
}

export function aiMetrics(rows: AiCaseRecord[]): AiMetrics {
  const sum = (f: (r: AiCaseRecord) => number) => rows.reduce((n, r) => n + f(r), 0);
  const answered = rows.filter((r) => r.source === "agent" && !r.abstained);
  const raises = rows.filter((r) => RANK[r.final] > RANK[r.gate]);
  return {
    cases: rows.length,
    decisionAccuracy: wilson(rows.filter((r) => r.final === r.expected).length, rows.length),
    decisionLowered: wilson(rows.filter((r) => RANK[r.final] < RANK[r.gate]).length, rows.length),
    raisesCorrect: wilson(raises.filter((r) => RANK[r.expected] > RANK[r.gate]).length, raises.length),
    answerRate: wilson(answered.length, rows.length),
    selectiveAccuracy: wilson(answered.filter((r) => r.final === r.expected).length, answered.length),
    needsHuman: wilson(rows.filter((r) => r.needsHuman).length, rows.length),
    citationValidity: wilson(
      sum((r) => r.claims.supported),
      sum((r) => r.claims.kept),
    ),
    citationsHeld: wilson(
      sum((r) => r.citations.held),
      sum((r) => r.citations.total),
    ),
    claimsDropped: wilson(
      sum((r) => r.claims.dropped),
      sum((r) => r.claims.proposed),
    ),
    toolCallsValid: wilson(
      sum((r) => r.tools.ok),
      sum((r) => r.tools.total),
    ),
    structuredValid: wilson(
      sum((r) => r.outputs.valid),
      sum((r) => r.outputs.calls),
    ),
    firstPassValid: wilson(
      sum((r) => r.outputs.firstPass),
      sum((r) => r.outputs.calls),
    ),
    aiOnlyPrecision: wilson(
      sum((r) => (r.aiOnly.labeled ? r.aiOnly.correct : 0)),
      sum((r) => (r.aiOnly.labeled ? r.aiOnly.total : 0)),
    ),
    aiOnlyUnlabeled: sum((r) => (r.aiOnly.labeled ? 0 : r.aiOnly.total)),
    aiOnlyRecall: wilson(
      sum((r) => r.lines.cited),
      sum((r) => r.lines.expected),
    ),
    availability: wilson(rows.filter((r) => r.source === "agent").length, rows.length),
    latencyMs: {
      p50: quantile(
        rows.map((r) => r.durationMs),
        0.5,
      ),
      p95: quantile(
        rows.map((r) => r.durationMs),
        0.95,
      ),
      max: Math.max(0, ...rows.map((r) => r.durationMs)),
    },
    costUsd: 0,
  };
}
