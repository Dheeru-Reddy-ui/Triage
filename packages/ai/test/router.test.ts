import { afterEach, describe, expect, it } from "vitest";
import { type Cache, MemoryCache } from "../src/cache";
import { PromptRegistry, parsePrompt } from "../src/prompts";
import type { RoleRegistry } from "../src/roles";
import {
  AiRouter,
  type AskFailure,
  type AskOptions,
  type AskSuccess,
  envKeys,
  type TraceEvent,
} from "../src/router";
import type { ReviewAnswerT } from "../src/schemas";
import { type ChatBody, fakeTime, goodResponder, MockProviders, REVIEW, testKeys } from "../src/testing";

/**
 * The router against a stand-in for every provider, enforcing the providers' published limits
 * (NVIDIA 40 requests a minute per account, Groq 10 a minute per model). These are the P3
 * done-when checks: a revoked key falls back with the switch in the trace, budgets are checked
 * before each call so 429s can't pile up, and a cache hit returns in under 50 ms.
 */

const prompts = PromptRegistry.load();
const VARS = {
  change: "K4DK900231",
  target: "K4P",
  targetRole: "production",
  gateFindings: "(none)",
  content:
    "<untrusted source=\"PROG:ZR_SD_PRICING\">\n8: CALL FUNCTION 'BAPI_PRICES_CONDITIONS'\n</untrusted>",
};

type Result = AskSuccess<ReviewAnswerT> | AskFailure;

let mock: MockProviders | undefined;
afterEach(async () => {
  await mock?.stop();
  mock = undefined;
});

async function setup(
  opts: { registry?: (r: RoleRegistry) => RoleRegistry; cache?: boolean; prompts?: PromptRegistry } = {},
) {
  const time = fakeTime();
  mock = await new MockProviders(time.clock).start();
  const base = mock.registry();
  const registry = opts.registry ? opts.registry(base) : base;
  const env = testKeys(registry);
  for (const p of Object.values(registry.providers))
    if (p.keyEnv) mock.keys.set(p.name, env[p.keyEnv] as string);
  // The providers' own limits, as they publish them.
  mock.accountRpm.set("nvidia", 40);
  for (const list of Object.values(registry.roles))
    for (const c of list) if (c.provider === "groq") mock.modelRpm.set(`groq|${c.model}`, 10);
  const cache: Cache | undefined = opts.cache ? new MemoryCache(5000, time.clock) : undefined;
  const make = (p: PromptRegistry) =>
    new AiRouter({
      registry,
      prompts: p,
      keys: envKeys(env),
      clock: time.clock,
      sleep: time.sleep,
      random: () => 0,
      cache,
      timeoutMs: 5000,
    });
  return { mock, router: make(opts.prompts ?? prompts), make, time, registry, env };
}

function review(router: AiRouter, extra: Partial<AskOptions> = {}): Promise<Result> {
  return router.ask<ReviewAnswerT>({
    prompt: "review",
    vars: VARS,
    mode: "public",
    cacheParts: ["K4DK900231", "target-state-1"],
    ...extra,
  });
}

const answeredBy = (r: AskSuccess<unknown> | AskFailure) =>
  r.ok ? `${r.provider}/${r.model}` : `failed: ${r.reason}`;
const ofType = <K extends TraceEvent["type"]>(trace: TraceEvent[], type: K) =>
  trace.filter((t): t is Extract<TraceEvent, { type: K }> => t.type === type);

/** The trace with timings dropped, for exact comparison. */
const steps = (trace: TraceEvent[]) =>
  trace.map((t) => {
    if (t.type === "attempt")
      return `attempt ${t.provider}/${t.model} #${t.try} ${t.outcome}${t.status ? ` ${t.status}` : ""}`;
    if (t.type === "switch") return `switch ${t.from} -> ${t.to}: ${t.reason}`;
    if (t.type === "skip") return `skip ${t.provider}/${t.model}: ${t.reason}`;
    if (t.type === "egress") return `egress ${t.provider} (${t.mode})`;
    if (t.type === "repair") return `repair ${t.provider}/${t.model}`;
    if (t.type === "wait") return `wait ${t.provider}/${t.model} ${t.ms} ms`;
    return `cache_hit ${t.provider}/${t.model}`;
  });

describe("revoking the NVIDIA key mid-run", () => {
  it("finishes the run on the fallback, and the trace shows the switch", async () => {
    const { mock, router } = await setup();
    const results: Result[] = [];
    for (let i = 0; i < 6; i++) {
      if (i === 2) mock.revoke("nvidia");
      results.push(await review(router));
    }

    expect(results.map(answeredBy)).toEqual([
      "nvidia/z-ai/glm-5.3",
      "nvidia/z-ai/glm-5.3",
      "groq/openai/gpt-oss-120b",
      "groq/openai/gpt-oss-120b",
      "groq/openai/gpt-oss-120b",
      "groq/openai/gpt-oss-120b",
    ]);
    for (const r of results) expect(r.ok && r.output).toEqual(REVIEW);

    // The review that met the revoked key: one 401, the provider's breaker opens, the router
    // skips NVIDIA's other model and switches to Groq.
    expect(steps((results[2] as Result).trace)).toEqual([
      "egress nvidia (public)",
      "attempt nvidia/z-ai/glm-5.3 #0 auth 401",
      "skip nvidia/deepseek-ai/deepseek-v4.1-flash: nvidia circuit open",
      "switch nvidia/z-ai/glm-5.3 -> groq/openai/gpt-oss-120b: nvidia rejected the key (HTTP 401)",
      "egress groq (public)",
      "attempt groq/openai/gpt-oss-120b #0 ok 200",
    ]);
    // Later reviews don't knock on NVIDIA again; the switch still shows, with the reason.
    expect(ofType((results[5] as Result).trace, "switch")).toEqual([
      {
        type: "switch",
        from: "nvidia/z-ai/glm-5.3",
        to: "groq/openai/gpt-oss-120b",
        reason: "nvidia circuit open",
      },
    ]);
    expect(mock.count({ provider: "nvidia", status: 401 })).toBe(1);
  });

  it("switches inside a single review when the key dies between the answer and its repair turn", async () => {
    const { mock, router } = await setup();
    let first = true;
    mock.responder = (provider, body) => {
      if (provider === "nvidia" && first) {
        first = false;
        mock?.revoke("nvidia");
        return { content: '{"decision": "PASS"}' };
      }
      return goodResponder(provider, body);
    };
    const r = await review(router);
    expect(answeredBy(r)).toBe("groq/openai/gpt-oss-120b");
    expect(steps(r.trace)).toEqual([
      "egress nvidia (public)",
      "attempt nvidia/z-ai/glm-5.3 #0 invalid 200",
      "repair nvidia/z-ai/glm-5.3",
      "attempt nvidia/z-ai/glm-5.3 #1 auth 401",
      "skip nvidia/deepseek-ai/deepseek-v4.1-flash: nvidia circuit open",
      "switch nvidia/z-ai/glm-5.3 -> groq/openai/gpt-oss-120b: nvidia rejected the key (HTTP 401)",
      "egress groq (public)",
      "attempt groq/openai/gpt-oss-120b #0 ok 200",
    ]);
  });

  it("reports a failure when no model can answer, so the deterministic engine decides alone", async () => {
    const { mock, router } = await setup();
    for (const p of ["nvidia", "groq", "openrouter", "zai"]) mock.revoke(p);
    const r = await router.ask({ prompt: "review", vars: VARS, mode: "trusted", role: "verifier" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toBe("every model failed or is out of budget");
    expect(steps(r.trace)).toEqual([
      "egress nvidia (trusted)",
      "attempt nvidia/moonshotai/kimi-k3.1-pro #0 auth 401",
      "switch nvidia/moonshotai/kimi-k3.1-pro -> groq/openai/gpt-oss-120b: nvidia rejected the key (HTTP 401)",
      "egress groq (trusted)",
      "attempt groq/openai/gpt-oss-120b #0 auth 401",
    ]);
  });
});

describe("budgets are checked before each call", () => {
  it("sends a burst of 100 reviews without a single 429", async () => {
    const { mock, router } = await setup();
    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        review(router, { cacheParts: [`K4DK9${String(i).padStart(5, "0")}`] }),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(100);
    expect(mock.count({ status: 429 })).toBe(0);
    // Each model gets what roles.yaml allows it; NVIDIA's two stay inside the shared 40.
    expect({
      glm: mock.count({ model: "z-ai/glm-5.3" }),
      deepseek: mock.count({ model: "deepseek-ai/deepseek-v4.1-flash" }),
      gptOss: mock.count({ model: "openai/gpt-oss-120b" }),
      qwen: mock.count({ model: "qwen/qwen3.8-27b" }),
      ollama: mock.count({ provider: "ollama" }),
    }).toEqual({ glm: 18, deepseek: 8, gptOss: 10, qwen: 10, ollama: 54 });
    // The models over budget were skipped before any request, with the reason in the trace.
    const skips = ofType((results[99] as Result).trace, "skip").map((s) => s.reason);
    expect(skips[0]).toBe("z-ai/glm-5.3 for reviewer per minute budget (18) used up; next slot in 60 s");
  });

  it("the same burst without the budget check sets off the 429 storm it prevents", async () => {
    const unlimited = (r: RoleRegistry): RoleRegistry => ({
      providers: Object.fromEntries(
        Object.entries(r.providers).map(([k, p]) => [
          k,
          { ...p, accountRpm: undefined, accountRpd: undefined },
        ]),
      ),
      roles: Object.fromEntries(
        Object.entries(r.roles).map(([k, l]) => [
          k,
          l.map((c) => ({ ...c, rpm: undefined, rpd: undefined })),
        ]),
      ),
    });
    const { mock, router } = await setup({ registry: unlimited });
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        review(router, { cacheParts: [`K4DK9${String(i).padStart(5, "0")}`] }),
      ),
    );
    // All 100 go to NVIDIA before any answer is back, and its account takes 40 a minute, so at least 60
    // come back 429. How many more the fallbacks draw depends on how the answers interleave.
    expect(mock.count({ provider: "nvidia", status: 429 })).toBeGreaterThanOrEqual(60);
  });

  it("a 429 the budget didn't foresee pauses the account until Retry-After, then NVIDIA is used again", async () => {
    const { mock, router, time } = await setup();
    mock.accountRpm.set("nvidia", 5); // the provider cut its limit below roles.yaml's
    const first = [];
    for (let i = 0; i < 20; i++) first.push(answeredBy(await review(router, { noCache: true })));
    expect(first.slice(0, 5)).toEqual(Array(5).fill("nvidia/z-ai/glm-5.3"));
    expect(first[5]).toBe("groq/openai/gpt-oss-120b");
    // One 429, then the whole account is paused: deepseek on the same key isn't tried either.
    expect(mock.count({ provider: "nvidia", status: 429 })).toBe(1);
    expect(mock.count({ provider: "nvidia" })).toBe(6);

    time.t.now += 61_000;
    expect(answeredBy(await review(router, { noCache: true }))).toBe("nvidia/z-ai/glm-5.3");
  });

  it("waits for a slot when it frees up within the allowed wait", async () => {
    const { router, time } = await setup();
    const start = time.t.now;
    const r = await router.ask({
      prompt: "canary",
      role: "judge",
      mode: "public",
      vars: { snippet: "WRITE 'x'.", question: "Is this a report?" },
      only: { provider: "nvidia", model: "deepseek-ai/deepseek-v4.1-flash" },
    });
    expect(r.ok).toBe(true);
    // judge allows deepseek 3 a minute; use them up, move the clock to 59 s, and the 4th waits 1 s.
    for (let i = 0; i < 2; i++)
      await router.ask({
        prompt: "canary",
        role: "judge",
        mode: "public",
        vars: { snippet: `WRITE '${i}'.`, question: "Is this a report?" },
        only: { provider: "nvidia", model: "deepseek-ai/deepseek-v4.1-flash" },
      });
    time.t.now = start + 59_000;
    const fourth = await router.ask({
      prompt: "canary",
      role: "judge",
      mode: "public",
      vars: { snippet: "WRITE 'y'.", question: "Is this a report?" },
      only: { provider: "nvidia", model: "deepseek-ai/deepseek-v4.1-flash" },
    });
    expect(fourth.ok).toBe(true);
    expect(steps(fourth.trace)[0]).toBe("wait nvidia/deepseek-ai/deepseek-v4.1-flash 1000 ms");
  });
});

describe("cache", () => {
  it("returns a hit in under 50 ms, without a request or a budget slot", async () => {
    const { mock, router } = await setup({ cache: true });
    mock.responder = (p, b) => ({ ...goodResponder(p, b), delayMs: 300 });
    const miss = await review(router);
    expect(miss.ok && miss.cached).toBe(false);

    const t0 = performance.now();
    const hit = await review(router);
    const wall = performance.now() - t0;
    expect(hit.ok && hit.cached).toBe(true);
    expect(wall).toBeLessThan(50);
    expect(hit.ok && hit.latencyMs).toBeLessThan(50);
    expect(hit.ok && hit.output).toEqual(REVIEW);
    expect(steps(hit.trace)).toEqual(["cache_hit nvidia/z-ai/glm-5.3"]);
    expect(mock.count({ kind: "chat" })).toBe(1);
    expect(router.quota.snapshot().find((q) => q.provider === "nvidia")?.minute.used).toBe(1);
  });

  it("misses when the target state or the prompt changes, and is skipped when asked", async () => {
    const { mock, router, make } = await setup({ cache: true });
    await review(router);
    expect((await review(router)).ok && mock.count({ kind: "chat" })).toBe(1);

    const otherState = await review(router, { cacheParts: ["K4DK900231", "target-state-2"] });
    expect(otherState.ok && otherState.cached).toBe(false);

    const original = prompts.get("review");
    const edited = parsePrompt(
      `---\nid: review\nrole: reviewer\nschema: review\nversion: 2\n---\n\n# System\n\n${original.system} Be brief.\n\n# User\n\n${original.user}\n`,
    );
    const newPrompt = await review(make(new PromptRegistry([edited])));
    expect(newPrompt.ok && newPrompt.cached).toBe(false);

    const noCache = await review(router, { noCache: true });
    expect(noCache.ok && noCache.cached).toBe(false);
    expect(mock.count({ kind: "chat" })).toBe(4);
  });
});

describe("routing rules", () => {
  it("local-only mode keeps every byte on the machine", async () => {
    const { mock, router } = await setup();
    const r = await review(router, { mode: "local" });
    expect(answeredBy(r)).toBe("ollama/qwen4:35b-a3b");
    expect(ofType(r.trace, "skip").map((s) => `${s.provider}: ${s.reason}`)).toEqual([
      "nvidia: local-only mode: code stays on this machine",
      "nvidia: local-only mode: code stays on this machine",
      "groq: local-only mode: code stays on this machine",
      "groq: local-only mode: code stays on this machine",
    ]);
    expect(mock.count({ provider: "nvidia" }) + mock.count({ provider: "groq" })).toBe(0);
  });

  it("trusted mode skips providers that may train on requests", async () => {
    const { mock, router } = await setup();
    const r = await router.ask({
      prompt: "canary",
      mode: "trusted",
      vars: { snippet: "WRITE 'x'.", question: "Is this a report?" },
    });
    expect(answeredBy(r)).toBe("groq/openai/gpt-oss-20b");
    expect(steps(r.trace)[0]).toBe(
      "skip zai/glm-4.7-flash: trusted mode: zai may train on requests (unknown)",
    );
    expect(mock.count({ provider: "zai" })).toBe(0);
  });

  it("keeps the verifier off the reviewer's lab", async () => {
    const { router } = await setup();
    const r = await router.ask({
      prompt: "verify",
      mode: "public",
      excludeLabs: ["moonshot"],
      vars: {
        severity: "BLOCK",
        category: "error_handling",
        claim: "The BAPI return table is never checked.",
        citations: "PROG:ZR_SD_PRICING:8",
        evidence: "8: CALL FUNCTION 'BAPI_PRICES_CONDITIONS'",
      },
    });
    expect(answeredBy(r)).toBe("groq/openai/gpt-oss-120b");
    expect(steps(r.trace)[0]).toBe(
      "skip nvidia/moonshotai/kimi-k3.1-pro: same lab as the reviewer (moonshot)",
    );
  });

  it("repairs an answer that breaks the schema once, then accepts it", async () => {
    const { mock, router } = await setup();
    const seen: ChatBody[] = [];
    mock.responder = (provider, body) => {
      seen.push(body);
      if (seen.length === 1)
        return {
          content: JSON.stringify({
            decision: "BLOCK",
            summary: "Looks risky.",
            findings: [],
            confidence: 0.9,
          }),
        };
      return goodResponder(provider, body);
    };
    const r = await review(router);
    expect(answeredBy(r)).toBe("nvidia/z-ai/glm-5.3");
    expect(steps(r.trace)).toEqual([
      "egress nvidia (public)",
      "attempt nvidia/z-ai/glm-5.3 #0 invalid 200",
      "repair nvidia/z-ai/glm-5.3",
      "attempt nvidia/z-ai/glm-5.3 #1 ok 200",
    ]);
    expect(ofType(r.trace, "repair")[0]?.issues).toBe(
      "findings: a BLOCK decision needs at least one BLOCK finding with citations",
    );
    const repairTurn = seen[1]?.messages ?? [];
    expect(repairTurn.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(repairTurn[3]?.content).toContain("did not match the required JSON schema");
  });

  it("moves on after a second invalid answer", async () => {
    const { mock, router } = await setup();
    mock.responder = (provider, body) =>
      provider === "nvidia" && body.model === "z-ai/glm-5.3"
        ? { content: "I think it is fine." }
        : goodResponder(provider, body);
    const r = await review(router);
    expect(answeredBy(r)).toBe("nvidia/deepseek-ai/deepseek-v4.1-flash");
    expect(ofType(r.trace, "switch")[0]?.reason).toBe("answer did not match the schema after a repair turn");
  });

  it("asks again without response_format when a model rejects it", async () => {
    const { mock, router } = await setup();
    mock.responder = (provider, body) =>
      body.response_format
        ? { status: 400, content: "response_format is not supported" }
        : goodResponder(provider, body);
    const r = await review(router);
    expect(answeredBy(r)).toBe("nvidia/z-ai/glm-5.3");
    expect(steps(r.trace)).toEqual([
      "egress nvidia (public)",
      "attempt nvidia/z-ai/glm-5.3 #0 bad_request 400",
      "attempt nvidia/z-ai/glm-5.3 #1 ok 200",
    ]);
  });

  it("retries a server error with backoff, then opens the model's breaker after repeated failures", async () => {
    const { mock, router } = await setup();
    mock.responder = (provider, body) =>
      body.model === "z-ai/glm-5.3" ? { status: 503, content: "overloaded" } : goodResponder(provider, body);
    const r = await review(router);
    expect(answeredBy(r)).toBe("nvidia/deepseek-ai/deepseek-v4.1-flash");
    expect(
      ofType(r.trace, "attempt")
        .filter((a) => a.model === "z-ai/glm-5.3")
        .map((a) => a.outcome),
    ).toEqual(["server", "server", "server"]);
    const next = await review(router);
    expect(steps(next.trace)[0]).toBe("skip nvidia/z-ai/glm-5.3: nvidia z-ai/glm-5.3 circuit open");
  });

  it("asks exactly one model when told to (the health watcher's canary)", async () => {
    const { mock, router } = await setup();
    const r = await router.ask({
      prompt: "canary",
      role: "reviewer",
      mode: "public",
      vars: { snippet: "DATA(lv) = lo->get_discount( 100 ).", question: "Does it call a missing method?" },
      only: { provider: "groq", model: "qwen/qwen3.8-27b" },
    });
    expect(answeredBy(r)).toBe("groq/qwen/qwen3.8-27b");
    expect(r.ok && r.output).toEqual({ answer: "yes" });
    expect(mock.count({ kind: "chat" })).toBe(1);
  });

  it("reports the prompt's ID, version and content hash on every answer", async () => {
    const { router } = await setup();
    const r = await review(router);
    expect(r.ok && { id: r.promptId, version: r.promptVersion, lab: r.lab }).toEqual({
      id: "review",
      version: 2,
      lab: "zai",
    });
    expect(r.ok && r.promptHash).toMatch(/^[0-9a-f]{64}$/);
  });
});
