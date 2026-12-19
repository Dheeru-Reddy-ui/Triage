/**
 * The policy decision point (plan P9, ADR-025): a workspace's pack is the built-in Rego with its
 * active versions layered over it, compiled once per set of versions. Every decision is recorded
 * with its input, its answer and the pack that gave it (the backtest replays them) and goes into
 * the audit chain. A pack that can't decide denies, with the reason.
 */
import { createHash } from "node:crypto";
import { appendAudit, canonical, schema, type Tx } from "@triage/db";
import {
  BUILTIN_FILES,
  layerFiles,
  type PolicyDecision,
  PolicyError,
  type PolicyFinding,
  type PolicyInput,
  ReleasePolicy,
  sha256,
} from "@triage/policies";
import { eq } from "drizzle-orm";

const { policies, policyDecisions } = schema;

export interface LoadedPack {
  policy: ReleasePolicy;
  hash: string;
  /** The workspace's active version of each file it changed. */
  versions: Record<string, number>;
}

export interface PolicyEngine {
  /** The workspace's pack as it stands (throws PolicyError if its active versions don't compile). */
  load(tx: Tx, workspaceId: string): Promise<LoadedPack>;
  /** Compiles files (layered over the built-in pack), cached like the active packs. */
  compile(files: Readonly<Record<string, string>>): ReleasePolicy;
  readonly base: Readonly<Record<string, string>>;
}

export function createPolicyEngine(
  opts: { base?: Readonly<Record<string, string>> | undefined; cacheSize?: number | undefined } = {},
): PolicyEngine {
  const base = opts.base ?? BUILTIN_FILES;
  const size = opts.cacheSize ?? 64;
  const cache = new Map<string, ReleasePolicy>();
  const compile = (layers: Readonly<Record<string, string>>): ReleasePolicy => {
    const key = Object.keys(layers)
      .sort()
      .map((p) => `${p}@${sha256(layers[p] ?? "")}`)
      .join("|");
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    const policy = new ReleasePolicy(layerFiles(layers, base));
    cache.set(key, policy);
    if (cache.size > size) cache.delete(cache.keys().next().value as string);
    return policy;
  };
  return {
    base,
    compile,
    async load(tx) {
      const rows = await tx
        .select({ path: policies.path, version: policies.version, source: policies.source })
        .from(policies)
        .where(eq(policies.status, "active"));
      const policy = compile(Object.fromEntries(rows.map((r) => [r.path, r.source])));
      return {
        policy,
        hash: policy.hash,
        versions: Object.fromEntries(rows.map((r) => [r.path, r.version])),
      };
    },
  };
}

export interface RecordedDecision extends PolicyDecision {
  id: string;
  packHash: string;
  /** Why the pack couldn't decide, when it couldn't (the decision is then a denial). */
  error?: string | undefined;
}

/** Who asks for the decision: a person, or the release workflow at its policy stage. */
export interface DecisionActor {
  type: "user" | "token" | "demo" | "system";
  id: string;
  name: string;
}

/** A denial for when the pack can't decide. */
export const engineFailure = (message: string): PolicyFinding => ({
  control: "engine",
  rule: "error",
  level: "deny",
  message,
});

export async function decideAndRecord(
  tx: Tx,
  engine: PolicyEngine,
  o: {
    workspaceId: string;
    releaseId: string;
    stageId?: string | undefined;
    actor: DecisionActor;
    input: PolicyInput;
  },
): Promise<RecordedDecision> {
  const started = performance.now();
  let decision: PolicyDecision;
  let packHash = "";
  let versions: Record<string, number> = {};
  let error: string | undefined;
  try {
    const pack = await engine.load(tx, o.workspaceId);
    packHash = pack.hash;
    versions = pack.versions;
    decision = pack.policy.decide(o.input);
  } catch (e) {
    if (!(e instanceof PolicyError)) throw e;
    error = e.message;
    decision = { allow: false, deny: [engineFailure(e.message)], warn: [] };
  }
  const durationMs = Math.round(performance.now() - started);
  const inputHash = createHash("sha256").update(canonical(o.input)).digest("hex");
  const [row] = await tx
    .insert(policyDecisions)
    .values({
      workspaceId: o.workspaceId,
      releaseId: o.releaseId,
      point: o.input.point,
      stageId: o.stageId ?? null,
      // The person the policy decided about; the audit event names who asked.
      actorId: o.input.actor.key,
      actorName: o.input.actor.name,
      allow: decision.allow,
      deny: decision.deny,
      warn: decision.warn,
      input: o.input,
      inputHash,
      packHash: packHash || "unavailable",
      versions,
      durationMs,
      createdAt: new Date(o.input.now),
    })
    .returning({ id: policyDecisions.id });
  if (!row) throw new Error("policy decision insert returned nothing");
  await appendAudit(tx, o.workspaceId, {
    actorType: o.actor.type === "system" ? "system" : o.actor.type,
    actorId: o.actor.id,
    actorName: o.actor.name,
    action: decision.allow ? "policy.allowed" : "policy.denied",
    subjectType: "release",
    subjectId: o.releaseId,
    data: {
      decision: row.id,
      point: o.input.point,
      stage: o.stageId ?? null,
      deny: decision.deny.map((f) => `${f.control}.${f.rule}`),
      warn: decision.warn.map((f) => `${f.control}.${f.rule}`),
      pack: packHash || null,
    },
    at: new Date(o.input.now),
  });
  return { ...decision, id: row.id, packHash, ...(error ? { error } : {}) };
}

/** Why a denial refuses, for an error message: the first reason and how many more. */
export function denialMessage(d: PolicyDecision): string {
  const [first, ...rest] = d.deny;
  if (!first) return "the release policy denies this";
  return `the release policy denies this: ${first.message}${rest.length ? ` (and ${rest.length} more)` : ""}`;
}
