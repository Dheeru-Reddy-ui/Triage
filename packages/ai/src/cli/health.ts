import { healthPath, loadHealth, runHealthCheck, saveHealth } from "../health";
import { PromptRegistry } from "../prompts";
import { loadRoles, type ProviderDef } from "../roles";
import { AiRouter, envKeys } from "../router";

/**
 * Runs the health watcher once: lists each provider's models, runs the canary on every role's
 * models, writes data/ai/health.json. The daily Temporal schedule (HEALTH_SCHEDULE) runs the same
 * check; this is the manual and CI entry point. Keys come from the environment, never arguments.
 */
const registry = loadRoles();
const keys = envKeys();
const configured = Object.values(registry.providers).filter((p) => p.local || keys(p));
const missing = Object.values(registry.providers).filter((p) => !p.local && !keys(p));
if (missing.length > 0)
  console.log(`no key for ${missing.map((p) => p.name).join(", ")}: their models are skipped`);

const router = new AiRouter({ registry, prompts: PromptRegistry.load(), keys, timeoutMs: 45_000 });
const report = await runHealthCheck({
  registry,
  router,
  keys: (name) => keys(registry.providers[name] as ProviderDef),
  previous: loadHealth(),
});
saveHealth(report);
console.table(
  report.models.map((m) => ({
    role: m.role,
    model: `${m.provider}/${m.model}`,
    listed: m.listed,
    score: `${m.score}/${m.of}`,
    ms: m.avgLatencyMs,
    status: m.status,
    reason: m.reason ?? "",
  })),
);
console.log(`checked ${configured.length} provider(s); wrote ${healthPath()}`);
