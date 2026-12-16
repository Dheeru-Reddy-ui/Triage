import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";

/**
 * Model roles (plan D.3), read from infra/gateway/roles.yaml. Code names a role, never a model:
 * swapping a model is an edit to that file.
 */

const Provider = z.object({
  baseUrl: z.url(),
  baseUrlEnv: z.string().optional(),
  keyEnv: z.string().optional(),
  accountRpm: z.int().positive().optional(),
  accountRpd: z.int().positive().optional(),
  failedAttemptsCount: z.boolean().optional(),
  trains: z.union([z.boolean(), z.literal("unknown")]),
  jsonSchema: z.boolean(),
  local: z.boolean().optional(),
});

const Candidate = z.object({
  provider: z.string(),
  model: z.string().min(1),
  lab: z.string().min(1),
  rpm: z.int().positive().optional(),
  rpd: z.int().positive().optional(),
  confirmed: z.boolean(),
});

const RolesFile = z.object({
  version: z.literal(1),
  providers: z.record(z.string(), Provider),
  roles: z.record(z.string(), z.array(Candidate).min(1)),
});

export type ProviderDef = z.infer<typeof Provider> & { name: string };
export type CandidateDef = z.infer<typeof Candidate>;

export interface RoleRegistry {
  providers: Record<string, ProviderDef>;
  roles: Record<string, CandidateDef[]>;
}

/** Repository root: the folder holding pnpm-workspace.yaml. */
export function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    dir = resolve(dir, "..");
  }
  throw new Error("pnpm-workspace.yaml not found above packages/ai");
}

export function parseRoles(text: string): RoleRegistry {
  const file = RolesFile.parse(parse(text));
  const providers: Record<string, ProviderDef> = {};
  for (const [name, p] of Object.entries(file.providers)) providers[name] = { ...p, name };
  for (const [role, list] of Object.entries(file.roles))
    for (const c of list)
      if (!providers[c.provider])
        throw new Error(`role ${role}: unknown provider ${c.provider} for ${c.model}`);
  // Cross-lab rule (ADR-004): whichever reviewer model answers, the verifier and the judge each have
  // a model from another lab to check it, so their mistakes don't overlap.
  for (const role of ["verifier", "judge"]) {
    const list = file.roles[role];
    if (!list) continue;
    for (const r of file.roles.reviewer ?? [])
      if (!list.some((c) => c.lab !== r.lab))
        throw new Error(
          `role ${role}: no model from a lab other than ${r.lab}, the lab of reviewer ${r.model}`,
        );
  }
  return { providers, roles: file.roles };
}

export function loadRoles(path = join(repoRoot(), "infra", "gateway", "roles.yaml")): RoleRegistry {
  return parseRoles(readFileSync(path, "utf8"));
}

/** Base URL of a provider: the environment override when set. */
export function baseUrlOf(p: ProviderDef, env: Record<string, string | undefined> = process.env): string {
  return (p.baseUrlEnv && env[p.baseUrlEnv]) || p.baseUrl;
}
