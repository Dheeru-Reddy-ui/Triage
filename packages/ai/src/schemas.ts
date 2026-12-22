import { z } from "zod";

/**
 * Output schemas. Every answer is validated with zod; the router allows one repair retry, then moves
 * to the next model. Providers that support it also get the JSON schema (plan D.6, point 3).
 */

/** A claim's evidence: `TYPE:NAME:line` (or a line range) in a reviewed object, or a tool result ID. */
export const Citation = z
  .string()
  .regex(
    /^(?:[A-Z0-9]{4}:[A-Z0-9_/]+:\d+(?:-\d+)?|tool:[a-z0-9_.-]+)$/i,
    "cite TYPE:NAME:line or tool:<result id>",
  );

export const Severity = z.enum(["INFO", "WARN", "BLOCK"]);
export const Decision = z.enum(["PASS", "WARN", "BLOCK"]);

export const AiFinding = z.object({
  severity: Severity,
  category: z.string().min(1).max(60),
  object: z.string().max(80).optional(),
  line: z.int().positive().optional(),
  message: z.string().min(1).max(600),
  citations: z.array(Citation).min(1).max(8),
});

export const ReviewAnswer = z
  .object({
    decision: Decision,
    summary: z.string().min(1).max(1500),
    findings: z.array(AiFinding).max(30),
    confidence: z.number().min(0).max(1),
  })
  // A BLOCK must rest on cited findings; the merge rule then checks those citations.
  .refine((a) => a.decision !== "BLOCK" || a.findings.some((f) => f.severity === "BLOCK"), {
    message: "a BLOCK decision needs at least one BLOCK finding with citations",
    path: ["findings"],
  });

export const Verification = z.object({
  agrees: z.boolean(),
  reason: z.string().min(1).max(800),
  citations: z.array(Citation).max(8),
});

/**
 * One step of the review agent (plan P4): a call to a read-only tool, or the answer. The tool name is
 * checked by the loop, which answers an unknown name with the list of tools.
 */
export const AgentToolCall = z.object({
  type: z.literal("tool"),
  tool: z.string().min(1).max(40),
  input: z.record(z.string(), z.unknown()).optional(),
});
export const AgentAnswer = z.object({ type: z.literal("answer"), answer: ReviewAnswer });
export const AgentStep = z.discriminatedUnion("type", [AgentToolCall, AgentAnswer]);

/** The eval judge's grade of one explanation (plan E.3: explanations faithful to the evidence). */
export const Judgement = z.object({
  faithful: z.boolean(),
  unsupported: z.array(z.string().max(300)).max(10),
  reason: z.string().min(1).max(800),
});

/** A tiny answer for key checks. */
export const Ping = z.object({ ok: z.boolean() });

/** The health watcher's canary: a yes/no question with a known answer. */
export const CanaryAnswer = z.object({ answer: z.enum(["yes", "no"]) });

/**
 * The audit copilot's query (plan P9): one SELECT over its views, or a refusal. The SQL is checked
 * against the copilot's allowlist and runs read-only under RLS; this only shapes the reply.
 */
export const CopilotQuery = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("sql"),
    sql: z.string().min(1).max(4000),
    explanation: z.string().max(400).optional(),
  }),
  z.object({ type: z.literal("refuse"), reason: z.string().min(1).max(400) }),
]);

/** The copilot's answer from the rows a query returned: every claim cites rows as [n]. */
export const CopilotAnswer = z.object({
  answer: z.string().min(1).max(1500),
  citations: z.array(z.int().positive()).max(50),
});

/**
 * A fix for one clean-core use (plan P10): line edits that move code onto a released successor, or
 * a refusal. TRiage applies the edits only where the lines are what they expect, and shows the
 * patch only when abaplint finds nothing new with it.
 */
export const CleanCoreFix = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("patch"),
    edits: z
      .array(
        z.object({
          line: z.int().positive(),
          old: z.array(z.string().max(500)).max(80),
          new: z.array(z.string().max(500)).max(120),
        }),
      )
      .min(1)
      .max(12),
    explanation: z.string().min(1).max(600),
  }),
  z.object({ type: z.literal("decline"), reason: z.string().min(1).max(400) }),
]);

export const RetrofitResolution = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("merge"),
    choices: z
      .array(z.enum(["maintenance", "project", "both"]))
      .min(1)
      .max(20),
  }),
  z.object({ type: z.literal("decline") }),
]);
export type RetrofitResolutionT = z.infer<typeof RetrofitResolution>;

export const SCHEMAS = {
  retrofit: RetrofitResolution,
  review: ReviewAnswer,
  verification: Verification,
  ping: Ping,
  canary: CanaryAnswer,
  agent_step: AgentStep,
  judgement: Judgement,
  copilot_query: CopilotQuery,
  copilot_answer: CopilotAnswer,
  clean_core_fix: CleanCoreFix,
} as const;

export type SchemaName = keyof typeof SCHEMAS;
export type ReviewAnswerT = z.infer<typeof ReviewAnswer>;
export type VerificationT = z.infer<typeof Verification>;
export type AgentStepT = z.infer<typeof AgentStep>;
export type AiFindingT = z.infer<typeof AiFinding>;
export type JudgementT = z.infer<typeof Judgement>;
export type CopilotQueryT = z.infer<typeof CopilotQuery>;
export type CopilotAnswerT = z.infer<typeof CopilotAnswer>;
export type CleanCoreFixT = z.infer<typeof CleanCoreFix>;

export function schemaOf(name: string): z.ZodType {
  const s = (SCHEMAS as Record<string, z.ZodType>)[name];
  if (!s) throw new Error(`unknown schema ${name}`);
  return s;
}

/**
 * The JSON object in a model's reply: the whole text, a fenced ```json block, or the first balanced
 * {...} in it. Reasoning models often think aloud before answering.
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const candidates: string[] = [trimmed];
  const fence = /```(?:json)?\s*\n([\s\S]*?)\n```/i.exec(trimmed);
  if (fence?.[1]) candidates.push(fence[1]);
  const start = trimmed.indexOf("{");
  if (start >= 0) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (inString) {
        if (c === "\\") i++;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        candidates.push(trimmed.slice(start, i + 1));
        break;
      }
    }
  }
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      // try the next candidate
    }
  }
  throw new Error("no JSON object in the reply");
}

/** Validation errors as one short line per issue, for the repair prompt. */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 10)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("\n");
}
