/**
 * The audit log as auditors read it (plan P9, screen 7): newest first, filtered by who, what and
 * which subject, with each event's place in the chain. And the vault built from the environment.
 */
import { schema, type Tx } from "@triage/db";
import { and, desc, eq, ilike, lt, type SQL } from "drizzle-orm";
import type { AuditVault } from "./anchors";
import { logKey, rekorV1 } from "./rekor";
import { signingKeyFromBase64, trustedKeys } from "./signing";

const { auditEvents } = schema;

export interface AuditQuery {
  /** Events before this sequence number (the next page). */
  before?: number | undefined;
  limit?: number | undefined;
  action?: string | undefined;
  actor?: string | undefined;
  subjectType?: string | undefined;
  subjectId?: string | undefined;
}

export interface AuditEventView {
  seq: number;
  at: string;
  actorType: string;
  actorName: string | null;
  action: string;
  subjectType: string | null;
  subjectId: string | null;
  data: Record<string, unknown>;
  hash: string;
  prevHash: string;
}

const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function listAudit(
  tx: Tx,
  workspaceId: string,
  q: AuditQuery = {},
): Promise<{ events: AuditEventView[]; next: number | null }> {
  const limit = Math.max(1, Math.min(200, q.limit ?? 50));
  const where: SQL[] = [eq(auditEvents.workspaceId, workspaceId)];
  if (q.before) where.push(lt(auditEvents.seq, q.before));
  if (q.action) where.push(ilike(auditEvents.action, like(q.action)));
  if (q.actor) where.push(ilike(auditEvents.actorName, like(q.actor)));
  if (q.subjectType) where.push(eq(auditEvents.subjectType, q.subjectType));
  if (q.subjectId) where.push(eq(auditEvents.subjectId, q.subjectId));
  const rows = await tx
    .select()
    .from(auditEvents)
    .where(and(...where))
    .orderBy(desc(auditEvents.seq))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    events: page.map((r) => ({
      seq: r.seq,
      at: r.createdAt.toISOString(),
      actorType: r.actorType,
      actorName: r.actorName,
      action: r.action,
      subjectType: r.subjectType,
      subjectId: r.subjectId,
      data: (r.data ?? {}) as Record<string, unknown>,
      hash: r.hash,
      prevHash: r.prevHash,
    })),
    next: rows.length > limit ? (page[page.length - 1]?.seq ?? null) : null,
  };
}

export interface AuditVaultSettings {
  /** TRIAGE_SIGNING_SEED. */
  seed: string;
  /** TRIAGE_TRUSTED_KEYS. */
  trusted?: string | undefined;
  /** TRIAGE_REKOR_ENABLED. */
  rekorEnabled?: boolean | undefined;
  /** REKOR_URL. */
  rekorUrl?: string | undefined;
  /** TRIAGE_REKOR_PUBLIC_KEY. */
  rekorPublicKey?: string | undefined;
  fetcher?: typeof fetch | undefined;
}

export async function auditVaultFrom(s: AuditVaultSettings): Promise<AuditVault> {
  const key = await signingKeyFromBase64(s.seed);
  return {
    key,
    trusted: trustedKeys(key, s.trusted),
    rekor: s.rekorEnabled && s.rekorUrl ? rekorV1(s.rekorUrl, s.fetcher) : undefined,
    rekorKey: s.rekorPublicKey ? logKey(s.rekorPublicKey) : undefined,
  };
}
