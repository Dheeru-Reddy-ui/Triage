import { stringify } from "yaml";
import type { CandidateDef, ProviderDef, RoleRegistry } from "./roles";

/**
 * Generates infra/gateway/litellm.yaml from roles.yaml (plan D.5), so the gateway and the in-process
 * router never disagree about models, order or limits. `pnpm --filter @triage/ai litellm` writes the
 * file; a test fails when the checked-in copy has drifted.
 *
 * Each role becomes model groups in roles.yaml order: `reviewer`, then `reviewer-2`, `reviewer-3`
 * and so on, with `fallbacks` trying them in that order. LiteLLM limits requests per deployment
 * (rpm) only; the per-day limits and NVIDIA's shared 40-a-minute account budget are recorded in
 * model_info and enforced by packages/ai's quota tracker, which also reads the providers' headers.
 */

const HEADER = `# Generated from infra/gateway/roles.yaml by \`pnpm --filter @triage/ai litellm\`. Do not edit:
# change roles.yaml and regenerate. A test fails when this file and roles.yaml disagree.
#
# Model groups follow roles.yaml order: <role>, <role>-2, <role>-3 ... and router_settings.fallbacks
# tries them in that order. LiteLLM enforces rpm per deployment; day limits and NVIDIA's shared
# account budget (accountRpm) are in model_info and enforced by packages/ai (quota tracker).
`;

/** LiteLLM's provider prefix and connection settings for one provider. */
function params(p: ProviderDef, c: CandidateDef): Record<string, unknown> {
  const key = p.keyEnv ? { api_key: `os.environ/${p.keyEnv}` } : {};
  switch (p.name) {
    case "nvidia":
      return { model: `nvidia_nim/${c.model}`, ...key };
    case "groq":
      return { model: `groq/${c.model}`, ...key };
    case "openrouter":
      return { model: `openrouter/${c.model}`, ...key };
    case "ollama":
      return {
        model: `ollama_chat/${c.model}`,
        api_base: p.baseUrlEnv ? `os.environ/${p.baseUrlEnv}` : p.baseUrl,
      };
    default:
      // Any other provider speaks the OpenAI API at its base URL (Z.ai does).
      return { model: `openai/${c.model}`, api_base: p.baseUrl, ...key };
  }
}

export function groupName(role: string, index: number): string {
  return index === 0 ? role : `${role}-${index + 1}`;
}

export function litellmConfig(registry: RoleRegistry): Record<string, unknown> {
  const modelList: Array<Record<string, unknown>> = [];
  const fallbacks: Array<Record<string, string[]>> = [];
  for (const [role, candidates] of Object.entries(registry.roles)) {
    candidates.forEach((c, i) => {
      const p = registry.providers[c.provider] as ProviderDef;
      modelList.push({
        model_name: groupName(role, i),
        litellm_params: { ...params(p, c), ...(c.rpm ? { rpm: c.rpm } : {}) },
        model_info: {
          lab: c.lab,
          confirmed: c.confirmed,
          ...(c.rpd ? { rpd: c.rpd } : {}),
          ...(p.accountRpm ? { account_rpm: p.accountRpm } : {}),
          ...(p.accountRpd ? { account_rpd: p.accountRpd } : {}),
        },
      });
    });
    if (candidates.length > 1)
      fallbacks.push({ [role]: candidates.slice(1).map((_, i) => groupName(role, i + 1)) });
  }
  return {
    model_list: modelList,
    router_settings: {
      fallbacks,
      num_retries: 2,
      timeout: 120,
      allowed_fails: 3,
      cooldown_time: 60,
      routing_strategy: "usage-based-routing-v2",
      redis_host: "valkey",
      redis_port: 6379,
    },
    litellm_settings: {
      cache: true,
      cache_params: { type: "redis", host: "valkey", port: 6379, ttl: 604_800 },
      drop_params: true,
    },
  };
}

export function litellmYaml(registry: RoleRegistry): string {
  return `${HEADER}\n${stringify(litellmConfig(registry), { lineWidth: 0 })}`;
}
