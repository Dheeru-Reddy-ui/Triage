/**
 * Daily AI-review quota per workspace (B.4, D.8). Counted from usage_events inside the workspace's
 * RLS scope, so a workspace only ever counts its own use.
 */
import { type Db, schema, type Tx, withWorkspace } from "@triage/db";
import { and, eq, gte, sql } from "drizzle-orm";
import { DEMO, nextUtcMidnight, PLANS, type Plan, utcDayStart } from "./plans";

export interface Allowance {
  limit: number;
  used: number;
  remaining: number;
  resetsAt: string;
}

export interface UsageEvent {
  kind: "review" | "ai_review" | "api_call";
  keySource?: "shared" | "byok" | "none";
  provider?: string | null;
  model?: string | null;
  actorType?: string;
  actorId?: string | null;
  meta?: Record<string, unknown>;
  at?: Date;
}

export async function recordUsage(tx: Tx, workspaceId: string, e: UsageEvent): Promise<void> {
  await tx.insert(schema.usageEvents).values({
    workspaceId,
    kind: e.kind,
    keySource: e.keySource ?? null,
    provider: e.provider ?? null,
    model: e.model ?? null,
    actorType: e.actorType ?? null,
    actorId: e.actorId ?? null,
    meta: e.meta ?? null,
    createdAt: e.at ?? new Date(),
  });
}

export interface QuotaSubject {
  id: string;
  plan: Plan;
  demo: boolean;
}

/** AI reviews left today on the shared key: the plan's limit, a per-workspace override, or the demo's. */
export async function sharedAiAllowance(db: Db, w: QuotaSubject, now = new Date()): Promise<Allowance> {
  return withWorkspace(db, w.id, (tx) => allowanceIn(tx, w, now));
}

async function allowanceIn(tx: Tx, w: QuotaSubject, now: Date): Promise<Allowance> {
  const [override] = await tx
    .select()
    .from(schema.quotas)
    .where(and(eq(schema.quotas.workspaceId, w.id), eq(schema.quotas.kind, "ai_review")));
  const limit = override?.dailyLimit ?? (w.demo ? DEMO.aiReviewsPerDay : PLANS[w.plan].sharedAiReviewsPerDay);
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.usageEvents)
    .where(
      and(
        eq(schema.usageEvents.workspaceId, w.id),
        eq(schema.usageEvents.kind, "ai_review"),
        eq(schema.usageEvents.keySource, "shared"),
        gte(schema.usageEvents.createdAt, utcDayStart(now)),
      ),
    );
  const used = Number(row?.n ?? 0);
  return { limit, used, remaining: Math.max(0, limit - used), resetsAt: nextUtcMidnight(now).toISOString() };
}

export interface Reservation {
  ok: boolean;
  /** The allowance after this reservation. */
  allowance: Allowance;
  /** Gives the slot back: the review ended without a live model call on the shared key. */
  release(): Promise<void>;
}

/**
 * Takes one of today's shared AI reviews before the review starts, so concurrent reviews can't
 * overspend the quota: a per-workspace advisory lock serializes the count and the insert.
 */
export async function reserveSharedAi(db: Db, w: QuotaSubject, now = new Date()): Promise<Reservation> {
  return withWorkspace(db, w.id, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ai-quota|${w.id}`}, 0))`);
    const allowance = await allowanceIn(tx, w, now);
    if (allowance.remaining <= 0) return { ok: false, allowance, release: async () => {} };
    const [row] = await tx
      .insert(schema.usageEvents)
      .values({ workspaceId: w.id, kind: "ai_review", keySource: "shared", createdAt: now })
      .returning({ id: schema.usageEvents.id, createdAt: schema.usageEvents.createdAt });
    let released = false;
    return {
      ok: true,
      allowance: { ...allowance, used: allowance.used + 1, remaining: allowance.remaining - 1 },
      release: async () => {
        if (released || !row) return;
        released = true;
        await withWorkspace(db, w.id, (t) =>
          t
            .delete(schema.usageEvents)
            .where(and(eq(schema.usageEvents.id, row.id), eq(schema.usageEvents.createdAt, row.createdAt))),
        );
      },
    };
  });
}
