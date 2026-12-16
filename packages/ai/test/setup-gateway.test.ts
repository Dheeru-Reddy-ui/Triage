import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { KeyVault, MemoryKeyStore } from "../src/byok";
import { PromptRegistry } from "../src/prompts";
import { loadRoles, parseRoles } from "../src/roles";
import { AiRouter, envKeys } from "../src/router";
import { aiFromEnv } from "../src/setup";
import { fakeTime, MockProviders, testKeys } from "../src/testing";

const prompts = PromptRegistry.load();
const VARS = {
  change: "K4DK900231",
  target: "K4P",
  targetRole: "production",
  gateFindings: "(none)",
  content: "x",
};
const GATEWAY_KEY = "test-gateway-key-0000";

let mock: MockProviders | undefined;
afterEach(async () => {
  await mock?.stop();
  mock = undefined;
});

async function gatewaySetup() {
  const time = fakeTime();
  mock = await new MockProviders(time.clock).start();
  const registry = mock.registry();
  const env = testKeys(registry);
  for (const p of Object.values(registry.providers))
    if (p.keyEnv) mock.keys.set(p.name, env[p.keyEnv] as string);
  mock.keys.set("litellm", GATEWAY_KEY);
  const deps = {
    registry,
    prompts,
    env,
    clock: time.clock,
    sleep: time.sleep,
    random: () => 0,
    gateway: { url: `${mock.url}/litellm`, apiKey: GATEWAY_KEY },
  };
  return { mock, deps, env, registry };
}

describe("LiteLLM gateway", () => {
  it("sends shared-key calls through the gateway as the role's model group, its fallbacks off", async () => {
    const { mock, deps, env } = await gatewaySetup();
    const router = new AiRouter({ ...deps, keys: envKeys(env) });
    const r = await router.ask({ prompt: "review", vars: VARS, mode: "public" });
    expect(r.ok && [r.provider, r.model]).toEqual(["nvidia", "z-ai/glm-5.3"]);
    const call = mock.calls.at(-1);
    expect([call?.provider, call?.model, call?.body?.disable_fallbacks, call?.body?.num_retries]).toEqual([
      "litellm",
      "reviewer",
      true,
      0,
    ]);
    expect(r.trace.find((t) => t.type === "egress")).toEqual({
      type: "egress",
      provider: "nvidia",
      model: "z-ai/glm-5.3",
      mode: "public",
      via: "gateway",
    });
    expect(mock.count({ provider: "nvidia" })).toBe(0);
  });

  it("reads the provider's limits through the gateway's prefixed headers and picks the next group", async () => {
    const { mock, deps, env } = await gatewaySetup();
    mock.responder = (_p, body) =>
      body.model === "reviewer"
        ? { status: 429, content: "rate limited", headers: { "llm_provider-retry-after": "30" } }
        : {
            content: JSON.stringify({
              decision: "PASS",
              summary: "Nothing beyond the deterministic findings.",
              findings: [],
              confidence: 0.8,
            }),
          };
    const router = new AiRouter({ ...deps, keys: envKeys(env) });
    const r = await router.ask({ prompt: "review", vars: VARS, mode: "public" });
    expect(r.ok && r.model).toBe("openai/gpt-oss-120b");
    // NVIDIA's account is paused for 30 s, so deepseek (reviewer-2) isn't tried; Groq answers as reviewer-3.
    expect(mock.calls.map((c) => `${c.model} ${c.status}`)).toEqual(["reviewer 429", "reviewer-3 200"]);
    const judge = deps.registry.roles.judge?.[0];
    if (!judge) throw new Error("roles.yaml has no judge");
    expect(router.quota.reserve("judge", judge).waitMs).toBe(30_000);
  });

  it("sends a workspace's own key straight to the provider, never through the gateway", async () => {
    const { mock, deps, env, registry } = await gatewaySetup();
    mock.keys.set("nvidia", "nvapi-test-workspace-0001");
    const vault = new KeyVault(randomBytes(32), new MemoryKeyStore());
    expect((await vault.add(registry, "w1", "nvidia", "nvapi-test-workspace-0001")).ok).toBe(true);
    const router = new AiRouter({ ...deps, keys: await vault.resolverFor("w1", envKeys(env)) });
    const r = await router.ask({ prompt: "review", vars: VARS, mode: "public", workspace: "w1" });
    expect(r.ok && r.provider).toBe("nvidia");
    expect(mock.calls.at(-1)).toMatchObject({ provider: "nvidia", model: "z-ai/glm-5.3", status: 200 });
    expect(mock.count({ provider: "litellm" })).toBe(0);
  });
});

describe("configuration", () => {
  it("rejects roles that leave the verifier no other lab to check the reviewer", () => {
    const yaml = (verifierLab: string) => `version: 1
providers:
  a: { baseUrl: "https://a.example/v1", keyEnv: A_KEY, trains: false, jsonSchema: true }
roles:
  reviewer:
    - { provider: a, model: m1, lab: zai, confirmed: true }
    - { provider: a, model: m2, lab: openai, confirmed: true }
  verifier:
    - { provider: a, model: v1, lab: ${verifierLab}, confirmed: true }
`;
    expect(() => parseRoles(yaml("zai"))).toThrow(
      "role verifier: no model from a lab other than zai, the lab of reviewer m1",
    );
    expect(() => parseRoles(yaml("openai"))).toThrow(
      "role verifier: no model from a lab other than openai, the lab of reviewer m2",
    );
    expect(parseRoles(yaml("moonshot")).roles.verifier).toHaveLength(1);
  });

  it("uses Ollama only once OLLAMA_BASE is set", () => {
    const registry = loadRoles();
    const plan = (env: Record<string, string>) =>
      new AiRouter({ registry, prompts, keys: envKeys(env), env }).plan("local", { mode: "local" });
    expect(plan({}).usable).toEqual([]);
    expect(plan({}).skipped.map((s) => s.type === "skip" && s.reason)).toEqual([
      "ollama is not configured (OLLAMA_BASE)",
      "ollama is not configured (OLLAMA_BASE)",
    ]);
    expect(plan({ OLLAMA_BASE: "http://localhost:11434/v1" }).usable.map((c) => c.model)).toEqual([
      "qwen4:35b-a3b",
      "gpt-oss:20b",
    ]);
  });

  it("builds the router from the environment, or says why there is none", () => {
    expect(aiFromEnv({ TRIAGE_AI_MODE: "offline", NVIDIA_API_KEY: "test-key-0000" })).toEqual({
      mode: "offline",
      providers: [],
      reason: "TRIAGE_AI_MODE is offline",
    });
    expect(aiFromEnv({})).toEqual({ mode: "auto", providers: [], reason: "no model provider is configured" });
    expect(aiFromEnv({ TRIAGE_AI_MODE: "replay" }).reason).toBe(
      "TRIAGE_AI_MODE=replay needs the recorded-response store (P5)",
    );
    const ai = aiFromEnv({ NVIDIA_API_KEY: "test-key-0000", OLLAMA_BASE: "http://localhost:11434/v1" });
    expect(ai.providers).toEqual(["nvidia", "ollama"]);
    expect(
      ai.router?.plan("reviewer", { mode: "public" }).usable.map((c) => `${c.provider}/${c.model}`),
    ).toEqual(["nvidia/z-ai/glm-5.3", "nvidia/deepseek-ai/deepseek-v4.1-flash", "ollama/qwen4:35b-a3b"]);
  });
});
