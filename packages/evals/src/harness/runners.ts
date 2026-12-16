import { AiRouter, envKeys, loadRoles, PromptRegistry, type RoleRegistry } from "@triage/ai";
import { MockProviders, STANDIN_REGISTRY, standinResponder } from "@triage/ai/testing";
import type { Cassette } from "./cassette";

/**
 * The eval runners (plan P5): the same review on four kinds of engine.
 *   offline  no model: the deterministic gate and its offline explanation (the leaderboard floor)
 *   standin  the rule-based stand-in models on a local mock provider: reproducible, no keys, for CI
 *   hosted   the free hosted models of infra/gateway/roles.yaml, with keys from the environment
 *   local    the models marked local (Ollama), for private-code mode and the Kaggle notebook
 * A pin restricts a role to one model, which is how the bake-off compares candidates.
 */

export type RunnerKind = "offline" | "standin" | "hosted" | "local";
export const RUNNERS: readonly RunnerKind[] = ["offline", "standin", "hosted", "local"];

export interface RunnerOptions {
  kind: RunnerKind;
  /** role -> "provider:model", e.g. { reviewer: "nvidia:z-ai/glm-5.3" }. */
  pin?: Record<string, string> | undefined;
  cassette?: Cassette | undefined;
  env?: Record<string, string | undefined> | undefined;
}

export interface Runner {
  kind: RunnerKind;
  router?: AiRouter | undefined;
  /** role -> the models it may use, in fallback order. */
  models: Record<string, string[]>;
  /** HTTP calls to providers so far (cassette hits included). */
  calls(): number;
  stop(): Promise<void>;
}

const ROLES = ["reviewer", "verifier", "judge"] as const;

/** The registry with each pinned role cut down to its one model. */
export function pinned(registry: RoleRegistry, pin: Record<string, string> = {}): RoleRegistry {
  const roles = { ...registry.roles };
  for (const [role, spec] of Object.entries(pin)) {
    const i = spec.indexOf(":");
    const [provider, model] = [spec.slice(0, i), spec.slice(i + 1)];
    const hit = (roles[role] ?? []).find((c) => c.provider === provider && c.model === model);
    if (!hit) throw new Error(`pin ${role}=${spec}: not a candidate for ${role} in roles.yaml`);
    roles[role] = [hit];
  }
  return { ...registry, roles };
}

function onlyProviders(registry: RoleRegistry, keep: (local: boolean) => boolean): RoleRegistry {
  const providers = Object.fromEntries(
    Object.entries(registry.providers).filter(([, p]) => keep(p.local === true)),
  );
  const roles = Object.fromEntries(
    Object.entries(registry.roles).map(([role, list]) => [role, list.filter((c) => c.provider in providers)]),
  );
  return { providers, roles };
}

export async function makeRunner(opts: RunnerOptions): Promise<Runner> {
  let calls = 0;
  const base = opts.cassette?.fetch ?? fetch;
  const counting: typeof fetch = (input, init) => {
    calls++;
    return base(input, init);
  };
  const models = (r: RoleRegistry) =>
    Object.fromEntries(
      ROLES.map((role) => [role, (r.roles[role] ?? []).map((c) => `${c.provider}:${c.model}`)]),
    );
  const prompts = PromptRegistry.load();

  if (opts.kind === "offline") return { kind: "offline", models: {}, calls: () => 0, stop: async () => {} };

  if (opts.kind === "standin") {
    const mock = await new MockProviders().start();
    mock.responder = standinResponder;
    const registry = pinned(mock.registry(STANDIN_REGISTRY), opts.pin);
    const router = new AiRouter({ registry, prompts, keys: () => undefined, fetch: counting });
    return { kind: "standin", router, models: models(registry), calls: () => calls, stop: () => mock.stop() };
  }

  const all = loadRoles();
  const registry = pinned(
    onlyProviders(all, (local) => (opts.kind === "local" ? local : !local)),
    opts.pin,
  );
  const env = opts.env ?? process.env;
  // Replaying a recorded run needs no keys: the cassette answers. A placeholder satisfies the router.
  const replay = opts.cassette?.mode === "replay";
  const keys = replay ? () => "replay-no-key" : envKeys(env);
  if (opts.kind === "hosted" && !replay) {
    const reviewers = registry.roles.reviewer ?? [];
    const keyOf = (provider: string) => registry.providers[provider]?.keyEnv;
    if (!reviewers.some((c) => env[keyOf(c.provider) ?? ""])) {
      const wanted = [...new Set(reviewers.map((c) => keyOf(c.provider)).filter(Boolean))].join(", ");
      throw new Error(
        `the hosted runner needs a provider key in the environment (${wanted || "none configured"})`,
      );
    }
  }
  const router = new AiRouter({ registry, prompts, keys, fetch: counting });
  return { kind: opts.kind, router, models: models(registry), calls: () => calls, stop: async () => {} };
}
