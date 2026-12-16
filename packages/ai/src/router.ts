import { z } from "zod";
import { CircuitBreaker } from "./breaker";
import { type Cache, cacheKey } from "./cache";
import { groupName } from "./litellm";
import { type DataMode, modeBlocks } from "./modes";
import { type Prompt, type PromptRegistry, render } from "./prompts";
import { type ChatMessage, chat, type ErrorKind, ProviderError } from "./providers";
import { type Clock, QuotaTracker } from "./quota";
import { baseUrlOf, type CandidateDef, type ProviderDef, type RoleRegistry } from "./roles";
import { describeIssues, extractJson, schemaOf } from "./schemas";

/**
 * Routes a prompt to the first model of its role that may and can answer, in roles.yaml order:
 * the data mode allows the provider, a key is available (the workspace's own first), the breaker
 * is closed and the budget has room. Retryable errors get up to two retries with jittered backoff;
 * an invalid answer gets one repair turn; anything else moves on to the next model. Every step is
 * in the trace, so a review shows which model answered and why others didn't.
 */

export type TraceEvent =
  | { type: "cache_hit"; provider: string; model: string }
  | { type: "skip"; provider: string; model: string; reason: string }
  | { type: "wait"; provider: string; model: string; ms: number; reason: string }
  | { type: "egress"; provider: string; model: string; mode: DataMode; via?: "gateway" | undefined }
  | {
      type: "attempt";
      provider: string;
      model: string;
      try: number;
      outcome: "ok" | "invalid" | ErrorKind;
      ms: number;
      status?: number | undefined;
    }
  | { type: "repair"; provider: string; model: string; issues: string }
  | { type: "switch"; from: string; to: string; reason: string };

/** Resolves the API key for a provider: the workspace's own (BYOK) first, else the shared one. */
export type KeyResolver = (provider: ProviderDef, workspace?: string) => string | undefined;

export function envKeys(env: Record<string, string | undefined> = process.env): KeyResolver {
  return (p) => (p.keyEnv ? env[p.keyEnv] || undefined : undefined);
}

export interface RouterDeps {
  registry: RoleRegistry;
  prompts: PromptRegistry;
  keys: KeyResolver;
  quota?: QuotaTracker;
  breaker?: CircuitBreaker;
  cache?: Cache | undefined;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  clock?: Clock;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  /** Longest wait for a budget slot before moving to the next model. */
  maxWaitMs?: number;
  timeoutMs?: number;
  /** Retries per model for retryable errors. */
  retries?: number;
  ttlSeconds?: number;
  /** Models the health watcher demoted ("provider|model"): tried after all others. */
  demoted?: ReadonlySet<string>;
  /** Trusted mode: only these providers (when set). */
  approved?: ReadonlySet<string>;
  /**
   * The LiteLLM gateway (ADR-003), when one runs. Calls on the shared keys go through it, addressed
   * as the role's model group for that model, with the gateway's own fallbacks and retries switched
   * off so this router stays the one that decides. Workspace keys (BYOK) and local models go direct.
   */
  gateway?: { url: string; apiKey?: string | undefined } | undefined;
}

export interface AskOptions {
  prompt: string;
  vars: Record<string, string>;
  role?: string | undefined;
  workspace?: string | undefined;
  mode: DataMode;
  /** Labs that may not answer: the cross-lab rule for verifiers and judges. */
  excludeLabs?: readonly string[] | undefined;
  /** Identity of the input beyond the prompt text, e.g. change ID and target-state hash. */
  cacheParts?: readonly string[] | undefined;
  noCache?: boolean | undefined;
  /** Ask exactly this model (the health watcher's canary), still subject to mode, key and budget. */
  only?: { provider: string; model: string } | undefined;
}

export interface CompleteOptions<T>
  extends Pick<AskOptions, "workspace" | "mode" | "excludeLabs" | "cacheParts" | "noCache" | "only"> {
  role: string;
  schema: z.ZodType<T>;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  /** The prompt the conversation started from: its hash keys the cache and goes on the answer. */
  prompt: { id: string; hash: string; version: number };
}

export type TokenUsage = { promptTokens?: number | undefined; completionTokens?: number | undefined };

export interface AskSuccess<T> {
  ok: true;
  output: T;
  provider: string;
  model: string;
  lab: string;
  promptId: string;
  promptHash: string;
  promptVersion: number;
  cached: boolean;
  latencyMs: number;
  /** Tokens of the call that answered (none on a cache hit). */
  usage?: TokenUsage | undefined;
  trace: TraceEvent[];
}

export interface AskFailure {
  ok: false;
  reason: string;
  trace: TraceEvent[];
}

const name = (c: CandidateDef) => `${c.provider}/${c.model}`;

export class AiRouter {
  readonly quota: QuotaTracker;
  readonly breaker: CircuitBreaker;
  private readonly clock: Clock;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(private readonly deps: RouterDeps) {
    this.clock = deps.clock ?? Date.now;
    this.quota = deps.quota ?? new QuotaTracker(deps.registry, this.clock);
    this.breaker = deps.breaker ?? new CircuitBreaker({}, this.clock);
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = deps.random ?? Math.random;
  }

  /** The candidates for a role in the order they will be tried, with the reasons others are out. */
  plan(
    role: string,
    opts: Pick<AskOptions, "mode" | "workspace" | "excludeLabs" | "only">,
  ): { usable: CandidateDef[]; skipped: TraceEvent[] } {
    const list = this.deps.registry.roles[role];
    if (!list) throw new Error(`unknown role ${role}`);
    const usable: CandidateDef[] = [];
    const skipped: TraceEvent[] = [];
    const env = this.deps.env ?? process.env;
    for (const c of list) {
      if (opts.only && (opts.only.provider !== c.provider || opts.only.model !== c.model)) continue;
      const p = this.deps.registry.providers[c.provider] as ProviderDef;
      const blocked = modeBlocks(p, opts.mode, this.deps.approved);
      const reason =
        blocked ??
        // A local model is used only once its endpoint is configured (OLLAMA_BASE), not guessed at.
        (p.local && p.baseUrlEnv && !env[p.baseUrlEnv]
          ? `${p.name} is not configured (${p.baseUrlEnv})`
          : undefined) ??
        (opts.excludeLabs?.includes(c.lab) ? `same lab as the reviewer (${c.lab})` : undefined) ??
        (!p.local && !this.deps.keys(p, opts.workspace) ? `no ${p.name} key configured` : undefined);
      if (reason) skipped.push({ type: "skip", provider: c.provider, model: c.model, reason });
      else usable.push(c);
    }
    const demoted = this.deps.demoted ?? new Set<string>();
    usable.sort(
      (a, b) =>
        Number(demoted.has(`${a.provider}|${a.model}`)) - Number(demoted.has(`${b.provider}|${b.model}`)),
    );
    return { usable, skipped };
  }

  /** A prompt by ID, as the router renders it. */
  prompt(id: string): Prompt {
    return this.deps.prompts.get(id);
  }

  async ask<T>(opts: AskOptions): Promise<AskSuccess<T> | AskFailure> {
    const prompt = this.deps.prompts.get(opts.prompt);
    return this.complete<T>({
      ...opts,
      role: opts.role ?? prompt.role,
      schema: schemaOf(prompt.schema) as z.ZodType<T>,
      messages: [
        { role: "system", content: render(prompt.system, opts.vars) },
        { role: "user", content: render(prompt.user, opts.vars) },
      ],
      temperature: prompt.temperature,
      maxTokens: prompt.maxTokens,
      prompt: { id: prompt.id, hash: prompt.hash, version: prompt.version },
    });
  }

  /**
   * One answer to a whole conversation: what `ask` does for a single prompt, and what the review
   * agent calls on every step with its growing message history.
   */
  async complete<T>(opts: CompleteOptions<T>): Promise<AskSuccess<T> | AskFailure> {
    const started = performance.now();
    const { role, schema } = opts;
    const { usable, skipped } = this.plan(role, opts);
    const trace: TraceEvent[] = [...skipped];
    const base = {
      promptId: opts.prompt.id,
      promptHash: opts.prompt.hash,
      promptVersion: opts.prompt.version,
    };
    const turns = opts.messages.map((m) => `${m.role}:${m.content}`);
    const keyFor = (c: CandidateDef) =>
      cacheKey([role, opts.prompt.hash, c.provider, c.model, ...(opts.cacheParts ?? []), ...turns]);

    const cache = opts.noCache ? undefined : this.deps.cache;
    if (cache)
      for (const c of usable) {
        const hit = await cache.get(keyFor(c));
        if (hit === undefined) continue;
        const parsed = schema.safeParse(JSON.parse(hit));
        if (!parsed.success) continue;
        trace.push({ type: "cache_hit", provider: c.provider, model: c.model });
        return {
          ok: true,
          output: parsed.data,
          provider: c.provider,
          model: c.model,
          lab: c.lab,
          ...base,
          cached: true,
          latencyMs: Math.round(performance.now() - started),
          trace,
        };
      }

    // The model the router is falling back from: the first one since the last call went out that
    // did not answer. The switch is recorded when the next request actually leaves, so models
    // skipped on the way (open breaker, no budget) show up as skips, not as switches.
    let from: { c: CandidateDef; reason: string } | undefined;
    for (const c of usable) {
      const onCall = () => {
        if (from) trace.push({ type: "switch", from: name(from.c), to: name(c), reason: from.reason });
        from = undefined;
      };
      const result = await this.tryCandidate<T>(c, opts, trace, onCall);
      if (result.ok) {
        if (cache) await cache.set(keyFor(c), JSON.stringify(result.output), this.deps.ttlSeconds ?? 604_800);
        return {
          ok: true,
          output: result.output,
          provider: c.provider,
          model: c.model,
          lab: c.lab,
          ...base,
          cached: false,
          latencyMs: Math.round(performance.now() - started),
          usage: result.usage,
          trace,
        };
      }
      from ??= { c, reason: result.reason };
    }
    return {
      ok: false,
      reason:
        usable.length === 0
          ? "no model may or can answer for this role"
          : "every model failed or is out of budget",
      trace,
    };
  }

  private async tryCandidate<T>(
    c: CandidateDef,
    opts: CompleteOptions<T>,
    trace: TraceEvent[],
    onCall: () => void,
  ): Promise<{ ok: true; output: T; usage?: TokenUsage | undefined } | { ok: false; reason: string }> {
    const { role, schema, temperature, maxTokens } = opts;
    const p = this.deps.registry.providers[c.provider] as ProviderDef;
    const apiKey = this.deps.keys(p, opts.workspace);
    const shared = p.keyEnv ? (this.deps.env ?? process.env)[p.keyEnv] : undefined;
    const gw =
      this.deps.gateway && !p.local && apiKey !== undefined && apiKey === shared
        ? this.deps.gateway
        : undefined;
    const ep = gw
      ? { baseUrl: `${gw.url.replace(/\/$/, "")}/v1`, apiKey: gw.apiKey }
      : { baseUrl: baseUrlOf(p, this.deps.env), apiKey };
    const model = gw ? groupName(role, this.deps.registry.roles[role]?.indexOf(c) ?? 0) : c.model;
    const extra = gw ? { disable_fallbacks: true, num_retries: 0 } : undefined;
    const messages: ChatMessage[] = opts.messages.map((m) => ({ ...m }));
    let jsonSchema: { name: string; schema: Record<string, unknown> } | undefined = p.jsonSchema
      ? { name: "answer", schema: z.toJSONSchema(schema) as Record<string, unknown> }
      : undefined;
    const retries = this.deps.retries ?? 2;
    let repaired = false;
    let egress = false;

    for (let attempt = 0; ; attempt++) {
      const gate = this.breaker.allows(c.provider, c.model);
      if (!gate.ok) {
        trace.push({
          type: "skip",
          provider: c.provider,
          model: c.model,
          reason: gate.reason ?? "circuit open",
        });
        return { ok: false, reason: gate.reason ?? "circuit open" };
      }
      const slot = await this.reserve(role, c, trace);
      if (!slot.ok) return { ok: false, reason: slot.reason };
      if (!egress) {
        onCall();
        trace.push({
          type: "egress",
          provider: c.provider,
          model: c.model,
          mode: opts.mode,
          ...(gw ? { via: "gateway" as const } : {}),
        });
        egress = true;
      }
      const t0 = performance.now();
      try {
        const res = await chat(
          ep,
          { model, messages, temperature, maxTokens, jsonSchema, extra },
          { timeoutMs: this.deps.timeoutMs ?? 60_000, fetch: this.deps.fetch },
        );
        this.quota.observe(c, res.status, res.headers);
        this.breaker.success(c.provider, c.model);
        let parsed: z.ZodSafeParseResult<T>;
        try {
          parsed = schema.safeParse(extractJson(res.text));
        } catch (e) {
          parsed = {
            success: false,
            error: new z.ZodError([
              { code: "custom", message: (e as Error).message, path: [], input: res.text },
            ]),
          } as z.ZodSafeParseResult<T>;
        }
        const ms = Math.round(performance.now() - t0);
        if (parsed.success) {
          trace.push({
            type: "attempt",
            provider: c.provider,
            model: c.model,
            try: attempt,
            outcome: "ok",
            ms,
            status: res.status,
          });
          return { ok: true, output: parsed.data, usage: res.usage };
        }
        trace.push({
          type: "attempt",
          provider: c.provider,
          model: c.model,
          try: attempt,
          outcome: "invalid",
          ms,
          status: res.status,
        });
        if (repaired) return { ok: false, reason: "answer did not match the schema after a repair turn" };
        const issues = describeIssues(parsed.error);
        trace.push({ type: "repair", provider: c.provider, model: c.model, issues });
        messages.push({ role: "assistant", content: res.text.slice(0, 8000) });
        messages.push({
          role: "user",
          content: `Your answer did not match the required JSON schema:\n${issues}\nReply with only the corrected JSON object.`,
        });
        repaired = true;
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        const ms = Math.round(performance.now() - t0);
        trace.push({
          type: "attempt",
          provider: c.provider,
          model: c.model,
          try: attempt,
          outcome: e.kind,
          ms,
          status: e.status,
        });
        if (e.headers) this.quota.observe(c, e.status ?? 0, e.headers);
        if (e.kind === "auth") {
          this.breaker.failure(c.provider, c.model, "auth");
          return { ok: false, reason: `${c.provider} rejected the key (HTTP ${e.status ?? "?"})` };
        }
        if (e.kind === "bad_request" && jsonSchema) {
          // Some models reject response_format; ask once more without it.
          jsonSchema = undefined;
          continue;
        }
        if (!e.retryable || attempt >= retries) {
          if (e.retryable) this.breaker.failure(c.provider, c.model, "transient");
          return { ok: false, reason: `${e.kind}${e.status ? ` (HTTP ${e.status})` : ""}` };
        }
        if (e.kind !== "rate_limit") this.breaker.failure(c.provider, c.model, "transient");
        await this.sleep(this.backoff(attempt));
      }
    }
  }

  /** Waits for a budget slot when the wait is short; otherwise reports why the model is skipped. */
  private async reserve(
    role: string,
    c: CandidateDef,
    trace: TraceEvent[],
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const maxWait = this.deps.maxWaitMs ?? 2000;
    for (;;) {
      const r = this.quota.reserve(role, c);
      if (r.ok) return { ok: true };
      if (r.waitMs > maxWait) {
        const reason = `${r.reason ?? "budget used up"}; next slot in ${Math.ceil(r.waitMs / 1000)} s`;
        trace.push({ type: "skip", provider: c.provider, model: c.model, reason });
        return { ok: false, reason };
      }
      trace.push({
        type: "wait",
        provider: c.provider,
        model: c.model,
        ms: r.waitMs,
        reason: r.reason ?? "budget",
      });
      await this.sleep(r.waitMs);
    }
  }

  /** Full-jitter exponential backoff: 0.5 s, 1 s, 2 s ... capped at 8 s. */
  private backoff(attempt: number): number {
    return Math.round(this.random() * Math.min(8000, 500 * 2 ** attempt));
  }
}
