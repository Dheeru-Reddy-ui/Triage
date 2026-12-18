import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeyVault, MemoryKeyStore, parseKek, validateKey } from "../src/byok";
import { demotedSet, HEALTH_SCHEDULE, judge, loadHealth, runHealthCheck, saveHealth } from "../src/health";
import { PromptRegistry } from "../src/prompts";
import { chat, ProviderError } from "../src/providers";
import type { ProviderDef } from "../src/roles";
import { AiRouter, envKeys } from "../src/router";
import { fakeTime, goodResponder, MockProviders, testKeys } from "../src/testing";

const prompts = PromptRegistry.load();

let mock: MockProviders | undefined;
afterEach(async () => {
  await mock?.stop();
  mock = undefined;
  vi.restoreAllMocks();
});

async function start() {
  const time = fakeTime();
  mock = await new MockProviders(time.clock).start();
  return { mock, time, registry: mock.registry() };
}

// Test values only: a random master key per run and obviously fake provider keys.
const kek = () => randomBytes(32);
const WS_KEY = "nvapi-test-workspace-key-0001";

describe("BYOK", () => {
  it("validates a key with one 1-token call, then stores it sealed", async () => {
    const { mock, registry } = await start();
    mock.keys.set("nvidia", WS_KEY);
    const store = new MemoryKeyStore();
    const vault = new KeyVault(kek(), store);
    const logs = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
    ];

    expect(await vault.add(registry, "w1", "nvidia", `  ${WS_KEY}\n`)).toEqual({ ok: true, last4: "0001" });
    const check = mock.calls.at(-1);
    expect(check?.body?.max_tokens).toBe(1);
    expect(check?.status).toBe(200);

    expect(await vault.reveal("w1", "nvidia")).toBe(WS_KEY);
    expect(await vault.list("w1")).toEqual([
      { provider: "nvidia", last4: "0001", addedAt: expect.any(String) },
    ]);
    // Nothing stored or logged holds the key in the clear.
    const stored = JSON.stringify(await store.listKeys("w1"));
    expect(stored).not.toContain(WS_KEY);
    expect(stored).not.toContain(Buffer.from(WS_KEY).toString("base64"));
    for (const spy of logs)
      for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(WS_KEY);
  });

  it("refuses a key the provider rejects, and accepts one that is only rate-limited", async () => {
    const { mock, registry } = await start();
    mock.keys.set("nvidia", "the-real-key-0000");
    expect(await validateKey(registry, "nvidia", "wrong-key-1234")).toEqual({
      ok: false,
      reason: "nvidia rejected the key",
    });
    const vault = new KeyVault(kek(), new MemoryKeyStore());
    expect(await vault.add(registry, "w1", "nvidia", "wrong-key-1234")).toEqual({
      ok: false,
      reason: "nvidia rejected the key",
    });
    expect(await vault.list("w1")).toEqual([]);

    mock.keys.delete("nvidia");
    mock.responder = () => ({ status: 429, content: "slow down" });
    expect(await validateKey(registry, "nvidia", "busy-key-5678")).toEqual({
      ok: true,
      model: "z-ai/glm-5.3",
    });
    expect(await validateKey(registry, "mistral", "x-key-0000")).toEqual({
      ok: false,
      reason: "unknown provider mistral",
    });
    expect(await vault.add(registry, "w1", "nvidia", "short")).toEqual({
      ok: false,
      reason: "that doesn't look like an API key",
    });
  });

  it("binds a sealed key to its workspace and provider, and detects tampering", async () => {
    const { mock, registry } = await start();
    mock.responder = goodResponder;
    const store = new MemoryKeyStore();
    const vault = new KeyVault(kek(), store);
    await vault.add(registry, "w1", "nvidia", WS_KEY);
    await vault.add(registry, "w2", "groq", "gsk-test-other-key-0002");
    const [k] = await store.listKeys("w1");
    if (!k) throw new Error("not stored");

    // Copied into another workspace, the sealed key won't open.
    await store.putKey({ ...k, workspace: "w2", provider: "nvidia" });
    await expect(vault.reveal("w2", "nvidia")).rejects.toThrow();
    // A flipped byte fails authentication.
    const data = Buffer.from(k.sealed.data, "base64");
    data[0] = (data[0] as number) ^ 1;
    await store.putKey({ ...k, sealed: { ...k.sealed, data: data.toString("base64") } });
    await expect(vault.reveal("w1", "nvidia")).rejects.toThrow();
    // Another master key can't open the data key.
    await expect(new KeyVault(kek(), store).reveal("w2", "groq")).rejects.toThrow();
  });

  it("seals other workspace secrets under the workspace's data key, bound to their use", async () => {
    const vault = new KeyVault(kek(), new MemoryKeyStore());
    const url = "https://example.webhook.office.com/webhookb2/test-0000";
    const sealed = await vault.sealFor("w1", "teams-webhook", url);
    expect(sealed.toString("utf8")).not.toContain("webhook.office.com");
    expect(await vault.openFor("w1", "teams-webhook", sealed)).toBe(url);
    // Not as another use, not in another workspace.
    await expect(vault.openFor("w1", "slack-token", sealed)).rejects.toThrow();
    await expect(vault.openFor("w2", "teams-webhook", sealed)).rejects.toThrow();
  });

  it("routes a workspace with its own key through that key, and others through the shared one", async () => {
    const { mock, registry, time } = await start();
    const shared = testKeys(registry);
    for (const p of Object.values(registry.providers))
      if (p.keyEnv) mock.keys.set(p.name, shared[p.keyEnv] as string);
    mock.keys.set("nvidia", WS_KEY); // only the workspace's own NVIDIA key works
    const vault = new KeyVault(kek(), new MemoryKeyStore());
    expect((await vault.add(registry, "w1", "nvidia", WS_KEY)).ok).toBe(true);

    const keys = await vault.resolverFor("w1", envKeys(shared));
    expect(keys(registry.providers.nvidia as ProviderDef, "w1")).toBe(WS_KEY);
    expect(keys(registry.providers.groq as ProviderDef, "w1")).toBe(shared.GROQ_API_KEY);
    expect(keys(registry.providers.nvidia as ProviderDef, "w2")).toBe(shared.NVIDIA_API_KEY);

    const router = new AiRouter({
      registry,
      prompts,
      keys,
      clock: time.clock,
      sleep: time.sleep,
      random: () => 0,
    });
    const vars = { snippet: "WRITE 'x'.", question: "Is this a report?" };
    const mine = await router.ask({
      prompt: "canary",
      role: "reviewer",
      mode: "public",
      vars,
      workspace: "w1",
    });
    expect(mine.ok && mine.provider).toBe("nvidia");
    const theirs = await router.ask({
      prompt: "canary",
      role: "reviewer",
      mode: "public",
      vars,
      workspace: "w2",
    });
    expect(theirs.ok && theirs.provider).toBe("groq");
  });

  it("keeps keys out of provider error messages", async () => {
    const { mock } = await start();
    mock.responder = () => ({
      status: 400,
      content: "bad key nvapi-ABCDEFGH12345678 for gsk_ZYXWVUTS98765432",
    });
    const err = await chat(
      { baseUrl: `${mock.url}/nvidia/v1`, apiKey: "x" },
      { model: "m", messages: [] },
    ).catch((e: ProviderError) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).message).not.toMatch(/ABCDEFGH|ZYXWVUTS/);
    expect((err as ProviderError).message).toContain("[key]");
  });

  it("needs a 32-byte master key", () => {
    expect(() => parseKek(undefined)).toThrow("TRIAGE_MASTER_KEY is not set");
    expect(() => parseKek(Buffer.alloc(16).toString("base64"))).toThrow("must decode to exactly 32 bytes");
    expect(parseKek(Buffer.alloc(32, 7).toString("base64"))).toHaveLength(32);
  });
});

describe("health watcher", () => {
  it.each([
    [
      { listed: false as const, score: 0, of: 3, timeouts: 0 },
      0,
      "demoted",
      "no longer in the provider's model list",
    ],
    [{ listed: true, score: 3, of: 3, timeouts: 1 }, 0, "demoted", "1 canary call(s) timed out"],
    [{ listed: true, score: 2, of: 3, timeouts: 0 }, 3, "demoted", "scored 2/3, down from 3"],
    [{ listed: true, score: 1, of: 3, timeouts: 0 }, 0, "demoted", "scored 1/3"],
    [{ listed: true, score: 2, of: 3, timeouts: 0 }, 2, "ok", undefined],
    [{ listed: "unknown" as const, score: 3, of: 3, timeouts: 0 }, 3, "ok", undefined],
  ])("judges %j (best %i) as %s", (run, best, status, reason) => {
    expect(judge(run, best)).toEqual(reason ? { status, reason } : { status });
  });

  it("lists models, runs the canary on every role's models, demotes failures, and the router tries them last", async () => {
    const { mock, registry, time } = await start();
    const env = testKeys(registry);
    for (const p of Object.values(registry.providers))
      if (p.keyEnv) mock.keys.set(p.name, env[p.keyEnv] as string);
    for (const [provider, ids] of Object.entries({
      nvidia: ["z-ai/glm-5.3", "deepseek-ai/deepseek-v4.1-flash"], // the Kimi ID is gone
      groq: ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"],
      openrouter: ["nvidia/nemotron-3-ultra:free"],
      zai: ["glm-4.7-flash"],
      ollama: ["qwen4:35b-a3b", "gpt-oss:20b"],
    }))
      mock.models.set(provider, ids);
    let glmAnswer: "yes" | undefined;
    mock.responder = (provider, body) => {
      if (body.model === "openai/gpt-oss-20b") return { content: '{"answer":"no"}' }; // always "no": 1/3
      if (body.model === "gpt-oss:20b") return { content: '{"answer":"yes"}', delayMs: 800 }; // too slow
      if (body.model === "z-ai/glm-5.3" && glmAnswer) return { content: `{"answer":"${glmAnswer}"}` };
      return goodResponder(provider, body);
    };
    const keys = envKeys(env);
    const router = new AiRouter({
      registry,
      prompts,
      keys,
      clock: time.clock,
      sleep: time.sleep,
      random: () => 0,
      timeoutMs: 150,
    });
    const deps = {
      registry,
      router,
      keys: (name: string) => keys(registry.providers[name] as ProviderDef),
      now: () => new Date(time.t.now),
    };

    const report = await runHealthCheck(deps);
    expect(report.checkedAt).toBe("2026-12-15T10:00:00.000Z");
    expect(
      report.models.map((m) => [
        m.role,
        `${m.provider}/${m.model}`,
        m.listed,
        `${m.score}/${m.of}`,
        m.status,
        m.reason,
      ]),
    ).toEqual([
      ["reviewer", "nvidia/z-ai/glm-5.3", true, "3/3", "ok", undefined],
      ["reviewer", "nvidia/deepseek-ai/deepseek-v4.1-flash", true, "3/3", "ok", undefined],
      ["reviewer", "groq/openai/gpt-oss-120b", true, "3/3", "ok", undefined],
      ["reviewer", "groq/qwen/qwen3.8-27b", true, "3/3", "ok", undefined],
      ["reviewer", "ollama/qwen4:35b-a3b", true, "3/3", "ok", undefined],
      [
        "verifier",
        "nvidia/moonshotai/kimi-k3.1-pro",
        false,
        "0/3",
        "demoted",
        "no longer in the provider's model list",
      ],
      ["verifier", "groq/openai/gpt-oss-120b", true, "3/3", "ok", undefined],
      [
        "reasoner",
        "nvidia/moonshotai/kimi-k3.1-pro",
        false,
        "0/3",
        "demoted",
        "no longer in the provider's model list",
      ],
      ["reasoner", "nvidia/z-ai/glm-5.3", true, "3/3", "ok", undefined],
      ["judge", "nvidia/deepseek-ai/deepseek-v4.1-flash", true, "3/3", "ok", undefined],
      ["judge", "openrouter/nvidia/nemotron-3-ultra:free", true, "3/3", "ok", undefined],
      ["cheap", "zai/glm-4.7-flash", true, "3/3", "ok", undefined],
      ["cheap", "groq/openai/gpt-oss-20b", true, "1/3", "demoted", "scored 1/3"],
      ["local", "ollama/qwen4:35b-a3b", true, "3/3", "ok", undefined],
      ["local", "ollama/gpt-oss:20b", true, "0/3", "demoted", "1 canary call(s) timed out"],
    ]);
    // An unlisted model costs no canary calls.
    expect(mock.count({ model: "moonshotai/kimi-k3.1-pro" })).toBe(0);

    const demoted = demotedSet(report);
    expect([...demoted].sort()).toEqual([
      "groq|openai/gpt-oss-20b",
      "nvidia|moonshotai/kimi-k3.1-pro",
      "ollama|gpt-oss:20b",
    ]);
    const next = new AiRouter({ registry, prompts, keys, demoted });
    expect(next.plan("verifier", { mode: "public" }).usable.map((c) => c.model)).toEqual([
      "openai/gpt-oss-120b",
      "moonshotai/kimi-k3.1-pro",
    ]);

    // The next day GLM-5.3 slips to 2/3: worse than its best, so it is demoted too.
    time.t.now += 86_400_000;
    glmAnswer = "yes";
    const second = await runHealthCheck({ ...deps, previous: report });
    expect(second.models.find((m) => m.role === "reviewer" && m.model === "z-ai/glm-5.3")).toMatchObject({
      score: 2,
      best: 3,
      status: "demoted",
      reason: "scored 2/3, down from 3",
    });

    const dir = mkdtempSync(join(tmpdir(), "triage-health-"));
    try {
      saveHealth(second, join(dir, "health.json"));
      expect(loadHealth(join(dir, "health.json"))).toEqual(second);
      expect(loadHealth(join(dir, "missing.json"))).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs daily before demo hours, one run at a time", () => {
    expect(HEALTH_SCHEDULE).toMatchObject({ cron: "10 5 * * *", overlap: "SKIP" });
  });
});
