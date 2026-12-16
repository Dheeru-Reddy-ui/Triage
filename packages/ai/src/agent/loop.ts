import type { DataMode } from "../modes";
import { render } from "../prompts";
import type { ChatMessage } from "../providers";
import type { AiRouter, TraceEvent } from "../router";
import { AgentAnswer, AgentStep, type AgentStepT, describeIssues, type ReviewAnswerT } from "../schemas";
import { TOOLS, type ToolDef, type ToolEnv, ToolError, toolCatalog } from "./tools";

/**
 * The review agent (plan P4): a JSON protocol that works the same on every provider. Each step the
 * model calls one read-only tool or answers; tool results come back as numbered, wrapped slices and
 * are logged as evidence. At most `maxSteps` steps, the answer included: on the last step only an
 * answer is accepted. Every step goes through the router, so budgets, breakers, fallbacks and the
 * cache apply per step, and a replay of the same review hits the cache at every step.
 */

export type AgentEvent =
  | {
      type: "step";
      step: number;
      provider: string;
      model: string;
      lab: string;
      cached: boolean;
      latencyMs: number;
      /** What the router did to get this answer: skips, waits, switches, retries. */
      routing: TraceEvent[];
    }
  | {
      type: "tool";
      step: number;
      id: string;
      tool: string;
      input: unknown;
      ok: boolean;
      /** False for a malformed call (unknown tool, input that doesn't parse); a tool's "not found" is valid. */
      valid: boolean;
      summary: string;
      ms: number;
    }
  | { type: "answer"; step: number; answer: ReviewAnswerT }
  | { type: "failed"; step: number; reason: string; routing: TraceEvent[] };

export interface AgentOptions {
  router: AiRouter;
  env: ToolEnv;
  /** Values for the prompt's placeholders, `tools` and `maxSteps` aside. */
  vars: Record<string, string>;
  promptId?: string | undefined;
  maxSteps?: number | undefined;
  tools?: readonly ToolDef[] | undefined;
  workspace?: string | undefined;
  mode: DataMode;
  cacheParts?: string[] | undefined;
  noCache?: boolean | undefined;
  onEvent?: ((e: AgentEvent) => void) | undefined;
  signal?: AbortSignal | undefined;
}

export interface AgentResult {
  ok: boolean;
  answer?: ReviewAnswerT | undefined;
  reason?: string | undefined;
  steps: number;
  /** The model that gave the answer. */
  answeredBy?: { provider: string; model: string; lab: string } | undefined;
  /** Labs of every model that answered a step: the verifier must come from another one. */
  labs: string[];
  prompt: { id: string; hash: string; version: number };
  /** Every step came from the cache. */
  cached: boolean;
  usage: { promptTokens: number; completionTokens: number; calls: number };
}

const LAST_STEP = 'This is your last step: reply with your answer now, as {"type": "answer", ...}.';

export async function runAgent(opts: AgentOptions): Promise<AgentResult> {
  const max = Math.max(1, opts.maxSteps ?? 8);
  const tools = opts.tools ?? TOOLS;
  const prompt = opts.router.prompt(opts.promptId ?? "agent");
  const vars = { ...opts.vars, tools: toolCatalog(tools), maxSteps: String(max) };
  const messages: ChatMessage[] = [
    { role: "system", content: render(prompt.system, vars) },
    { role: "user", content: render(prompt.user, vars) },
  ];
  const meta = { id: prompt.id, hash: prompt.hash, version: prompt.version };
  const labs = new Set<string>();
  const usage = { promptTokens: 0, completionTokens: 0, calls: 0 };
  const seen = new Map<string, string>();
  let cached = true;
  const emit = (e: AgentEvent) => opts.onEvent?.(e);
  const result = (step: number, extra: Partial<AgentResult>): AgentResult => ({
    ok: false,
    steps: step,
    labs: [...labs],
    prompt: meta,
    cached,
    usage,
    ...extra,
  });

  for (let step = 1; step <= max; step++) {
    if (opts.signal?.aborted) return result(step - 1, { reason: "cancelled" });
    const last = step === max;
    const res = await opts.router.complete<AgentStepT>({
      role: prompt.role,
      schema: last ? AgentAnswer : AgentStep,
      messages: last ? [...messages, { role: "user", content: LAST_STEP }] : messages,
      temperature: prompt.temperature,
      maxTokens: prompt.maxTokens,
      prompt: meta,
      workspace: opts.workspace,
      mode: opts.mode,
      cacheParts: opts.cacheParts,
      noCache: opts.noCache,
    });
    if (!res.ok) {
      emit({ type: "failed", step, reason: res.reason, routing: res.trace });
      return result(step, { reason: res.reason });
    }
    labs.add(res.lab);
    cached &&= res.cached;
    if (!res.cached) {
      usage.calls++;
      usage.promptTokens += res.usage?.promptTokens ?? 0;
      usage.completionTokens += res.usage?.completionTokens ?? 0;
    }
    emit({
      type: "step",
      step,
      provider: res.provider,
      model: res.model,
      lab: res.lab,
      cached: res.cached,
      latencyMs: res.latencyMs,
      routing: res.trace,
    });
    const out = res.output;
    messages.push({ role: "assistant", content: JSON.stringify(out) });
    if (out.type === "answer") {
      emit({ type: "answer", step, answer: out.answer });
      return result(step, {
        ok: true,
        answer: out.answer,
        answeredBy: { provider: res.provider, model: res.model, lab: res.lab },
      });
    }
    const reply = await runTool(out, tools, opts.env, seen, step, emit);
    messages.push({ role: "user", content: reply });
  }
  return result(max, { reason: `no answer within ${max} steps` });
}

async function runTool(
  call: Extract<AgentStepT, { type: "tool" }>,
  tools: readonly ToolDef[],
  env: ToolEnv,
  seen: Map<string, string>,
  step: number,
  emit: (e: AgentEvent) => void,
): Promise<string> {
  const def = tools.find((t) => t.name === call.tool);
  if (!def) {
    emit({
      type: "tool",
      step,
      id: "",
      tool: call.tool,
      input: call.input ?? {},
      ok: false,
      valid: false,
      summary: "unknown tool",
      ms: 0,
    });
    return `There is no tool "${call.tool}". The tools are: ${tools.map((t) => t.name).join(", ")}.`;
  }
  const signature = `${def.name} ${JSON.stringify(call.input ?? {})}`;
  const earlier = seen.get(signature);
  if (earlier) return `You already called ${def.name} with this input: its result is tool:${earlier} above.`;
  const id = env.evidence.nextId(def.name);
  const started = performance.now();
  let ok = false;
  let text: string;
  let summary: string;
  const parsed = def.input.safeParse(call.input ?? {});
  if (!parsed.success) {
    text = `invalid input: ${describeIssues(parsed.error)}. Expected ${def.signature}`;
    summary = "invalid input";
  } else {
    try {
      const out = await def.run(env, parsed.data as never);
      ok = true;
      text = out.text;
      summary = out.summary;
    } catch (err) {
      text = err instanceof ToolError ? err.message : "the tool failed";
      summary = text;
    }
  }
  const ms = Math.round(performance.now() - started);
  env.evidence.record({ id, tool: def.name, input: call.input ?? {}, ok, ms, summary, text });
  if (ok) seen.set(signature, id);
  emit({
    type: "tool",
    step,
    id,
    tool: def.name,
    input: call.input ?? {},
    ok,
    valid: parsed.success,
    summary,
    ms,
  });
  return ok ? `Result tool:${id}\n${text}` : `tool:${id} failed: ${text}`;
}
