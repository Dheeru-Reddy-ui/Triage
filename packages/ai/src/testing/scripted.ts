import type { ChatBody, Reply, Responder } from "./mock-providers";

/**
 * Scripted models for agent tests and offline demos. The agent's prompt is recognized by its
 * protocol line, the verifier's by its opening; each scripted step sees the conversation so far.
 */

export type Script = Array<Record<string, unknown> | ((body: ChatBody) => Record<string, unknown>)>;

export const isAgent = (body: ChatBody) =>
  body.messages.some((m) => m.role === "system" && m.content.includes("You work in steps"));
export const isVerifier = (body: ChatBody) =>
  body.messages.some((m) => m.role === "system" && m.content.startsWith("You check one claim"));
export const isJudge = (body: ChatBody) =>
  body.messages.some((m) => m.role === "system" && m.content.startsWith("You grade whether"));

/** The agent's step number: assistant turns so far, plus one. */
export function stepOf(body: ChatBody): number {
  return body.messages.filter((m) => m.role === "assistant").length + 1;
}

export interface ScriptedOptions {
  /** Steps of the review agent, in order; the last is repeated if the agent asks for more. */
  agent: Script;
  /** The verifier's answer for each claim it is asked about. */
  verifier?: ((body: ChatBody, provider: string) => Record<string, unknown>) | undefined;
  /** Simulated latency per call, by role. */
  delayMs?: { agent?: number; verifier?: number } | undefined;
  /** Providers that fail every call, e.g. to force a switch. */
  down?: ReadonlySet<string> | undefined;
}

export function scriptedResponder(opts: ScriptedOptions): Responder {
  return (provider, body): Reply => {
    if (opts.down?.has(provider)) return { status: 503, content: "unavailable" };
    if (isVerifier(body)) {
      const answer = opts.verifier?.(body, provider) ?? {
        agrees: true,
        reason: "The cited line shows it.",
        citations: [],
      };
      return { content: JSON.stringify(answer), delayMs: opts.delayMs?.verifier };
    }
    if (isAgent(body)) {
      const i = Math.min(stepOf(body), opts.agent.length) - 1;
      const step = opts.agent[i];
      const out = typeof step === "function" ? step(body) : step;
      return { content: JSON.stringify(out ?? {}), delayMs: opts.delayMs?.agent };
    }
    return { status: 400, content: "unexpected prompt" };
  };
}

/** A tool call step. */
export const tool = (name: string, input: Record<string, unknown> = {}) => ({
  type: "tool",
  tool: name,
  input,
});

/** An answer step. */
export const answer = (a: {
  decision: "PASS" | "WARN" | "BLOCK";
  summary?: string;
  findings?: Array<Record<string, unknown>>;
  confidence?: number;
}) => ({
  type: "answer",
  answer: { summary: "Reviewed.", findings: [], confidence: 0.8, ...a },
});
