import { isAbsolute, join } from "node:path";
import { demotedSet, loadHealth } from "./health";
import { PromptRegistry } from "./prompts";
import type { RoleRegistry } from "./roles";
import { loadRoles, repoRoot } from "./roles";
import { AiRouter, envKeys, type KeyResolver, type RouterDeps } from "./router";

/**
 * Builds the AI layer from the environment (packages/config's provider settings). Without a router
 * the caller uses the offline floor: the deterministic gate decides and the explanation is
 * templated (plan D.6 point 11).
 */

export type AiMode = "auto" | "offline" | "replay" | "record";

export interface AiSetup {
  mode: AiMode;
  router?: AiRouter | undefined;
  /** Providers with a key (or, for Ollama, an endpoint) configured. */
  providers: string[];
  /** Why there is no router. */
  reason?: string | undefined;
}

export function aiFromEnv(
  env: Record<string, string | undefined> = process.env,
  extra: Partial<RouterDeps> = {},
): AiSetup {
  const mode = (env.TRIAGE_AI_MODE || "auto") as AiMode;
  if (mode === "offline") return { mode, providers: [], reason: "TRIAGE_AI_MODE is offline" };
  if (mode === "replay" || mode === "record")
    return { mode, providers: [], reason: `TRIAGE_AI_MODE=${mode} needs the recorded-response store (P5)` };
  const file = env.TRIAGE_MODELS_FILE || "infra/gateway/roles.yaml";
  const registry = loadRoles(isAbsolute(file) ? file : join(repoRoot(), file));
  const keys = envKeys(env);
  const providers = Object.values(registry.providers)
    .filter((p) => (p.local ? Boolean(p.baseUrlEnv && env[p.baseUrlEnv]) : Boolean(keys(p))))
    .map((p) => p.name);
  if (providers.length === 0) return { mode, providers, reason: "no model provider is configured" };
  const router = new AiRouter({
    registry,
    prompts: PromptRegistry.load(),
    keys,
    env,
    gateway: env.LITELLM_URL ? { url: env.LITELLM_URL, apiKey: env.LITELLM_KEY || undefined } : undefined,
    demoted: demotedSet(loadHealth()),
    ...extra,
  });
  return { mode, router, providers };
}

export interface WorkspaceRouterFactory {
  registry: RoleRegistry;
  /** A router on the given keys only, with its own budgets and breaker: a workspace's own capacity. */
  create(keys: KeyResolver): AiRouter;
}

/**
 * Routers for workspaces that bring their own keys (plan D.9): the shared router's roles, prompts and
 * demotions, on the workspace's keys alone. Available even when the server has no shared key; not in
 * offline, replay or record mode. Calls go direct, never through the shared gateway.
 */
export function workspaceRouters(
  env: Record<string, string | undefined> = process.env,
  extra: Partial<RouterDeps> = {},
): WorkspaceRouterFactory | undefined {
  const mode = (env.TRIAGE_AI_MODE || "auto") as AiMode;
  if (mode !== "auto") return undefined;
  const file = env.TRIAGE_MODELS_FILE || "infra/gateway/roles.yaml";
  const registry = loadRoles(isAbsolute(file) ? file : join(repoRoot(), file));
  const prompts = PromptRegistry.load();
  const demoted = demotedSet(loadHealth());
  return {
    registry,
    create: (keys) => new AiRouter({ registry, prompts, keys, env, demoted, ...extra, gateway: undefined }),
  };
}
