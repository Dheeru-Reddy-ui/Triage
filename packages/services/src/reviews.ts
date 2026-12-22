/**
 * Stored reviews (plan P6): the review as the API returned it, its findings (rules and AI), the
 * agent's tool calls and every citation with its verdict, all inside the workspace's RLS scope. The
 * audit log records which provider saw which change (D.7).
 */
import type { ReviewOutcome } from "@triage/ai";
import { appendAudit, type Db, schema, withWorkspace } from "@triage/db";
import { and, desc, eq, gte, lt, ne, sql } from "drizzle-orm";
import { recordUsage } from "./quota";
import { enqueueWebhooks } from "./webhooks";

export type KeySource = "shared" | "byok" | "none";
export type Via = "ui" | "api" | "demo" | "github" | "cli" | "mcp" | "release" | "bridge";

export interface ReviewMeta {
  via: Via;
  actorType: "user" | "token" | "demo" | "system";
  actorId: string | null;
  actorName?: string | null;
  keySource: KeySource;
  mode: string;
  at?: Date;
}

/** Did a model answer from a live call (not the cache, not the offline floor)? */
export function usedModel(o: ReviewOutcome): boolean {
  return o.ai.source === "agent" && !o.ai.cached && o.ai.usage.calls > 0;
}

export async function saveReview(
  db: Db,
  workspaceId: string,
  o: ReviewOutcome,
  meta: ReviewMeta,
): Promise<string> {
  const at = meta.at ?? new Date();
  const ai = o.ai.source === "agent" ? o.ai : undefined;
  return withWorkspace(db, workspaceId, async (tx) => {
    const [row] = await tx
      .insert(schema.reviews)
      .values({
        workspaceId,
        target: { kind: "transport", id: o.change, system: o.target },
        decision: o.decision,
        needsHuman: o.needsHuman,
        model: ai?.model ?? null,
        provider: ai?.provider ?? null,
        promptHash: ai?.prompt.hash ?? null,
        cacheKey: o.stateHash,
        via: meta.via,
        actorType: meta.actorType,
        actorId: meta.actorId,
        durationMs: Math.round(o.durationMs),
        result: o as unknown as Record<string, unknown>,
        createdAt: at,
      })
      .returning({ id: schema.reviews.id });
    const reviewId = row!.id;
    await enqueueWebhooks(tx, workspaceId, {
      type: "review.completed",
      id: reviewId,
      change: o.change,
      target: o.target,
      decision: o.decision,
    });

    const rules = o.gate.findings.map((f) => ({
      workspaceId,
      reviewId,
      check: f.check,
      severity: f.severity,
      object: f.object ?? null,
      line: f.line ?? null,
      source: "rule",
      message: f.message,
      data: { rule: f.rule, ref: f.ref, fingerprint: f.fingerprint, preExisting: f.preExisting },
    }));
    if (rules.length > 0) await tx.insert(schema.findings).values(rules);

    const verified = o.verification?.agrees === true;
    for (const f of ai?.findings ?? []) {
      const [fr] = await tx
        .insert(schema.findings)
        .values({
          workspaceId,
          reviewId,
          check: f.category,
          severity: f.severity,
          object: f.object ?? null,
          line: f.line ?? null,
          source: verified ? "verified_ai" : "ai",
          message: f.message,
          data: { textChecked: f.textChecked },
        })
        .returning({ id: schema.findings.id });
      if (f.verdicts.length > 0)
        await tx.insert(schema.citations).values(
          f.verdicts.map((v) => ({
            workspaceId,
            findingId: fr!.id,
            ref: v.citation,
            held: v.ok,
            quote: v.problem ? String(v.problem) : null,
          })),
        );
    }

    if (o.tools.length > 0)
      await tx.insert(schema.agentSteps).values(
        o.tools.map((t, i) => ({
          workspaceId,
          reviewId,
          step: i + 1,
          tool: t.tool,
          input: t.input as Record<string, unknown>,
          ok: t.ok,
          summary: t.summary,
          ms: Math.round(t.ms),
        })),
      );

    await recordUsage(tx, workspaceId, {
      kind: "review",
      keySource: meta.keySource,
      provider: ai?.provider ?? null,
      model: ai?.model ?? null,
      actorType: meta.actorType,
      actorId: meta.actorId,
      at,
    });
    if (ai && usedModel(o) && meta.keySource === "byok")
      await recordUsage(tx, workspaceId, {
        kind: "ai_review",
        keySource: "byok",
        provider: ai.provider,
        model: ai.model,
        actorType: meta.actorType,
        actorId: meta.actorId,
        at,
      });

    await appendAudit(tx, workspaceId, {
      actorType: meta.actorType,
      actorId: meta.actorId,
      actorName: meta.actorName ?? null,
      action: "review.create",
      subjectType: "review",
      subjectId: reviewId,
      data: {
        change: o.change,
        target: o.target,
        decision: o.decision,
        needsHuman: o.needsHuman,
        via: meta.via,
        mode: meta.mode,
        // Which provider saw the change (D.7), and on whose key.
        provider: ai?.provider ?? null,
        model: ai?.model ?? null,
        keySource: meta.keySource,
      },
      at,
    });
    return reviewId;
  });
}

export interface ReviewSummary {
  id: string;
  change: string;
  target: string;
  decision: string;
  needsHuman: boolean;
  provider: string | null;
  model: string | null;
  via: string;
  actorType: string;
  durationMs: number | null;
  createdAt: string;
}

export async function listReviews(
  db: Db,
  workspaceId: string,
  opts: { limit?: number; before?: Date } = {},
): Promise<ReviewSummary[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  return withWorkspace(db, workspaceId, async (tx) => {
    const rows = await tx
      .select({
        id: schema.reviews.id,
        target: schema.reviews.target,
        decision: schema.reviews.decision,
        needsHuman: schema.reviews.needsHuman,
        provider: schema.reviews.provider,
        model: schema.reviews.model,
        via: schema.reviews.via,
        actorType: schema.reviews.actorType,
        durationMs: schema.reviews.durationMs,
        createdAt: schema.reviews.createdAt,
      })
      .from(schema.reviews)
      .where(opts.before ? lt(schema.reviews.createdAt, opts.before) : undefined)
      .orderBy(desc(schema.reviews.createdAt))
      .limit(limit);
    return rows.map((r) => {
      const t = r.target as { id?: string; system?: string };
      return {
        id: r.id,
        change: t.id ?? "",
        target: t.system ?? "",
        decision: r.decision,
        needsHuman: r.needsHuman,
        provider: r.provider,
        model: r.model,
        via: r.via,
        actorType: r.actorType,
        durationMs: r.durationMs,
        createdAt: r.createdAt.toISOString(),
      };
    });
  });
}

export async function getReview(
  db: Db,
  workspaceId: string,
  id: string,
): Promise<{ id: string; createdAt: string; via: string; result: Record<string, unknown> } | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  return withWorkspace(db, workspaceId, async (tx) => {
    const [r] = await tx
      .select({
        id: schema.reviews.id,
        createdAt: schema.reviews.createdAt,
        via: schema.reviews.via,
        result: schema.reviews.result,
      })
      .from(schema.reviews)
      .where(and(eq(schema.reviews.id, id), eq(schema.reviews.workspaceId, workspaceId)));
    return r
      ? {
          id: r.id,
          createdAt: r.createdAt.toISOString(),
          via: r.via,
          result: r.result as Record<string, unknown>,
        }
      : undefined;
  });
}

/** The newest review of each change, per target system: what the changes table and readiness show. */
export interface LatestReview {
  id: string;
  change: string;
  target: string;
  decision: string;
  needsHuman: boolean;
  createdAt: string;
}

export async function latestReviews(db: Db, workspaceId: string, target?: string): Promise<LatestReview[]> {
  return withWorkspace(db, workspaceId, async (tx) => {
    const change = sql<string>`${schema.reviews.target}->>'id'`;
    const system = sql<string>`${schema.reviews.target}->>'system'`;
    const rows = await tx
      .selectDistinctOn([change, system], {
        id: schema.reviews.id,
        change,
        target: system,
        decision: schema.reviews.decision,
        needsHuman: schema.reviews.needsHuman,
        createdAt: schema.reviews.createdAt,
      })
      .from(schema.reviews)
      .where(target ? sql`${system} = ${target}` : undefined)
      .orderBy(change, system, desc(schema.reviews.createdAt));
    return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
  });
}

/** Findings above INFO since a date, per target system and check: the dashboard's heatmap. */
export interface HeatCell {
  system: string;
  check: string;
  findings: number;
  reviews: number;
  block: number;
}

export async function findingsHeatmap(db: Db, workspaceId: string, since: Date): Promise<HeatCell[]> {
  return withWorkspace(db, workspaceId, async (tx) => {
    const system = sql<string>`${schema.reviews.target}->>'system'`;
    const rows = await tx
      .select({
        system,
        check: schema.findings.check,
        findings: sql<number>`count(*)::int`,
        reviews: sql<number>`count(distinct ${schema.reviews.id})::int`,
        block: sql<number>`count(*) filter (where ${schema.findings.severity} = 'BLOCK')::int`,
      })
      .from(schema.findings)
      .innerJoin(schema.reviews, eq(schema.reviews.id, schema.findings.reviewId))
      .where(and(gte(schema.reviews.createdAt, since), ne(schema.findings.severity, "INFO")))
      .groupBy(system, schema.findings.check);
    return rows.map((r) => ({
      ...r,
      findings: Number(r.findings),
      reviews: Number(r.reviews),
      block: Number(r.block),
    }));
  });
}
