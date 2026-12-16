import { createHash } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { auditEvents, auditHeads } from "./schema/index";
import type { Tx } from "./workspace";

/** The chain's first `prev_hash`. */
export const GENESIS = "0".repeat(64);

export interface AuditInput {
  actorType: "user" | "token" | "system" | "demo";
  actorId?: string | null;
  actorName?: string | null;
  action: string;
  subjectType?: string | null;
  subjectId?: string | null;
  data?: Record<string, unknown>;
  at?: Date;
}

/** JSON with sorted keys at every level: the same event always hashes the same. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

interface Hashed {
  workspaceId: string;
  seq: number;
  createdAt: Date;
  actorType: string;
  actorId: string | null;
  actorName: string | null;
  action: string;
  subjectType: string | null;
  subjectId: string | null;
  data: unknown;
}

export function eventHash(prevHash: string, e: Hashed): string {
  const body = canonical({
    workspaceId: e.workspaceId,
    seq: e.seq,
    createdAt: e.createdAt.toISOString(),
    actorType: e.actorType,
    actorId: e.actorId,
    actorName: e.actorName,
    action: e.action,
    subjectType: e.subjectType,
    subjectId: e.subjectId,
    data: e.data,
  });
  return createHash("sha256").update(`${prevHash}\n${body}`).digest("hex");
}

/**
 * Appends one event to the workspace's chain (ADR-007). Call inside withWorkspace: the head row is
 * locked FOR UPDATE, so concurrent appends take turns and the chain never forks.
 */
export async function appendAudit(
  tx: Tx,
  workspaceId: string,
  input: AuditInput,
): Promise<{ seq: number; hash: string }> {
  await tx
    .insert(auditHeads)
    .values({ workspaceId, seq: 0, hash: GENESIS })
    .onConflictDoNothing({ target: auditHeads.workspaceId });
  const [head] = await tx
    .select()
    .from(auditHeads)
    .where(eq(auditHeads.workspaceId, workspaceId))
    .for("update");
  if (!head) throw new Error("audit head missing: is the transaction scoped to this workspace?");
  const createdAt = new Date(Math.floor((input.at ?? new Date()).getTime()));
  const e: Hashed = {
    workspaceId,
    seq: head.seq + 1,
    createdAt,
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    actorName: input.actorName ?? null,
    action: input.action,
    subjectType: input.subjectType ?? null,
    subjectId: input.subjectId ?? null,
    data: input.data ?? {},
  };
  const hash = eventHash(head.hash, e);
  await tx
    .insert(auditEvents)
    .values({ ...e, data: e.data as Record<string, unknown>, prevHash: head.hash, hash });
  await tx.update(auditHeads).set({ seq: e.seq, hash }).where(eq(auditHeads.workspaceId, workspaceId));
  return { seq: e.seq, hash };
}

export interface AuditVerification {
  ok: boolean;
  events: number;
  /** The first event whose hash or link doesn't hold. */
  brokenAt?: number;
  reason?: string;
  head?: string;
}

/** Recomputes the chain from the first event: any edited, deleted or reordered row breaks it. */
export async function verifyAudit(tx: Tx, workspaceId: string): Promise<AuditVerification> {
  const rows = await tx
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.workspaceId, workspaceId))
    .orderBy(asc(auditEvents.seq));
  let prev = GENESIS;
  let expectSeq = 1;
  for (const r of rows) {
    if (r.seq !== expectSeq)
      return { ok: false, events: rows.length, brokenAt: r.seq, reason: `expected event ${expectSeq}` };
    if (r.prevHash !== prev)
      return { ok: false, events: rows.length, brokenAt: r.seq, reason: "link to the previous event broken" };
    if (eventHash(prev, r) !== r.hash)
      return {
        ok: false,
        events: rows.length,
        brokenAt: r.seq,
        reason: "event changed after it was written",
      };
    prev = r.hash;
    expectSeq++;
  }
  const [head] = await tx.select().from(auditHeads).where(eq(auditHeads.workspaceId, workspaceId));
  if (head && (head.seq !== rows.length || head.hash !== prev))
    return {
      ok: false,
      events: rows.length,
      brokenAt: rows.length + 1,
      reason: "events missing at the end",
      head: head.hash,
    };
  return { ok: true, events: rows.length, head: prev };
}

export const auditCount = (tx: Tx, workspaceId: string) =>
  tx
    .select({ n: sql<number>`count(*)::int` })
    .from(auditEvents)
    .where(eq(auditEvents.workspaceId, workspaceId));
