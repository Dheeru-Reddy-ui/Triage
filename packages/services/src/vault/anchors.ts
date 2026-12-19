/**
 * The audit log's daily anchors (plan P9, ADR-024). Once a day, the events a workspace appended since
 * its last anchor become a Merkle tree over their hashes; the tree's root, the chain's head and the
 * previous anchor's root are signed with TRiage's Ed25519 key. With TRIAGE_REKOR_ENABLED the signed
 * statement is also recorded in Sigstore Rekor (never for demo workspaces). Someone who can write to
 * the database can re-hash the chain after editing a row, but can't re-sign the anchors, and can't
 * take the statement out of Rekor: the anchor covering the edit stops matching.
 */

import type { KeyObject } from "node:crypto";
import {
  appendAudit,
  canonical,
  type Db,
  rowsOf,
  schema,
  type Tx,
  verifyAudit,
  withWorkspace,
} from "@triage/db";
import { and, asc, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { equalBytes, fromHex, inclusionProof, leafHash, merkleRoot, rootFromLeafHash, toHex } from "./merkle";
import { checkRekorEntry, type Rekor, type RekorCheck, type RekorEntry } from "./rekor";
import { b64, fromB64, publicKeyPem, type SigningKey, verifySignature } from "./signing";

const { auditEvents, auditAnchors, workspaces } = schema;

export const ANCHOR_KIND = "triage.audit-anchor/v1";

/** What an anchor signs: canonical JSON of this. */
export interface AnchorStatement {
  kind: typeof ANCHOR_KIND;
  workspace: string;
  /** The UTC day the anchor was made. */
  day: string;
  from: number;
  to: number;
  count: number;
  /** RFC 6962 tree head over the events' hashes (hex). */
  root: string;
  /** The hash of event `to`, which commits to the whole chain before it. */
  head: string;
  previous: string | null;
  key: string;
}

export interface AuditVault {
  key: SigningKey;
  /** Public keys anchors may be signed with, by id (the current key and earlier ones). */
  trusted: ReadonlyMap<string, Uint8Array>;
  /** Set when TRIAGE_REKOR_ENABLED is true. */
  rekor?: Rekor | undefined;
  /** The log's public key, to check its checkpoints and signed entry timestamps. */
  rekorKey?: KeyObject | undefined;
}

export const utcDay = (d: Date): string => d.toISOString().slice(0, 10);

const encoder = new TextEncoder();

type AnchorRow = typeof auditAnchors.$inferSelect;

export async function eventsBetween(tx: Tx, workspaceId: string, from: number, to: number) {
  return tx
    .select({ seq: auditEvents.seq, hash: auditEvents.hash })
    .from(auditEvents)
    .where(
      and(eq(auditEvents.workspaceId, workspaceId), gte(auditEvents.seq, from), lte(auditEvents.seq, to)),
    )
    .orderBy(asc(auditEvents.seq));
}

const lastAnchor = async (tx: Tx, workspaceId: string) =>
  (
    await tx
      .select()
      .from(auditAnchors)
      .where(eq(auditAnchors.workspaceId, workspaceId))
      .orderBy(desc(auditAnchors.toSeq))
      .limit(1)
  )[0];

/**
 * Anchors the events since the workspace's last anchor, unless today already has one or there is
 * nothing new. Idempotent across instances: a second anchor for the same day or range is refused by
 * the table's unique indexes and skipped. Returns the new anchor, or null.
 */
export async function anchorWorkspace(
  db: Db,
  workspaceId: string,
  vault: AuditVault,
  now = new Date(),
): Promise<AnchorRow | null> {
  const day = utcDay(now);
  const made = await withWorkspace(db, workspaceId, async (tx) => {
    const [today] = await tx
      .select({ id: auditAnchors.id })
      .from(auditAnchors)
      .where(and(eq(auditAnchors.workspaceId, workspaceId), eq(auditAnchors.day, day)));
    if (today) return null;
    const prev = await lastAnchor(tx, workspaceId);
    const from = (prev?.toSeq ?? 0) + 1;
    const [head] = await tx
      .select({ seq: schema.auditHeads.seq })
      .from(schema.auditHeads)
      .where(eq(schema.auditHeads.workspaceId, workspaceId));
    if (!head || head.seq < from) return null;
    const events = await eventsBetween(tx, workspaceId, from, head.seq);
    events.forEach((e, i) => {
      if (e.seq !== from + i) throw new Error(`audit event ${from + i} is missing: verify the chain`);
    });
    const last = events[events.length - 1];
    if (!last) return null;
    const statement: AnchorStatement = {
      kind: ANCHOR_KIND,
      workspace: workspaceId,
      day,
      from,
      to: last.seq,
      count: events.length,
      root: toHex(merkleRoot(events.map((e) => fromHex(e.hash)))),
      head: last.hash,
      previous: prev?.merkleRoot ?? null,
      key: vault.key.id,
    };
    const text = canonical(statement);
    const signature = b64(await vault.key.sign(encoder.encode(text)));
    const [row] = await tx
      .insert(auditAnchors)
      .values({
        workspaceId,
        day,
        fromSeq: statement.from,
        toSeq: statement.to,
        count: statement.count,
        merkleRoot: statement.root,
        chainHead: statement.head,
        previousRoot: statement.previous,
        statement: text,
        signature,
        keyId: vault.key.id,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) return null;
    await appendAudit(tx, workspaceId, {
      actorType: "system",
      actorName: "TRiage",
      action: "audit.anchored",
      subjectType: "audit_anchor",
      subjectId: row.id,
      data: { day, from: statement.from, to: statement.to, count: statement.count, root: statement.root },
      at: now,
    });
    const [ws] = await tx
      .select({ demo: workspaces.demo })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    return { row, demo: ws?.demo ?? false };
  });
  if (!made) return null;
  if (vault.rekor && !made.demo)
    return (await recordInRekor(db, workspaceId, made.row.id, vault)) ?? made.row;
  return made.row;
}

/**
 * Records an anchor's signed statement in Rekor and keeps the log's answer. A failure is kept on the
 * anchor (`rekor_error`) and tried again by the next run.
 */
export async function recordInRekor(
  db: Db,
  workspaceId: string,
  anchorId: string,
  vault: AuditVault,
): Promise<AnchorRow | null> {
  const rekor = vault.rekor;
  if (!rekor) return null;
  const a = await withWorkspace(
    db,
    workspaceId,
    async (tx) => (await tx.select().from(auditAnchors).where(eq(auditAnchors.id, anchorId)))[0],
  );
  if (!a || a.rekorUuid) return a ?? null;
  let entry: RekorEntry;
  try {
    entry = await rekor.record(
      encoder.encode(a.statement),
      fromB64(a.signature),
      publicKeyOf(vault, a.keyId),
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return withWorkspace(
      db,
      workspaceId,
      async (tx) =>
        (
          await tx
            .update(auditAnchors)
            .set({ rekorUrl: rekor.url, rekorError: message.slice(0, 500) })
            .where(eq(auditAnchors.id, anchorId))
            .returning()
        )[0] ?? null,
    );
  }
  return withWorkspace(db, workspaceId, async (tx) => {
    const [row] = await tx
      .update(auditAnchors)
      .set({
        rekorUrl: rekor.url,
        rekorUuid: entry.uuid,
        rekorLogIndex: entry.logIndex,
        rekorLogId: entry.logId,
        rekorIntegratedTime: new Date(entry.integratedTime * 1000),
        rekorBody: entry.body,
        rekorProof: entry.proof,
        rekorSet: entry.set,
        rekorError: null,
      })
      .where(eq(auditAnchors.id, anchorId))
      .returning();
    await appendAudit(tx, workspaceId, {
      actorType: "system",
      actorName: "TRiage",
      action: "audit.anchor_recorded",
      subjectType: "audit_anchor",
      subjectId: anchorId,
      data: { day: a.day, rekor: rekor.url, uuid: entry.uuid, logIndex: entry.logIndex },
    });
    return row ?? null;
  });
}

function publicKeyOf(vault: AuditVault, id: string): Uint8Array {
  const key = vault.trusted.get(id);
  if (!key) throw new Error(`signing key ${id} isn't trusted here`);
  return key;
}

export interface AnchorRunResult {
  anchored: number;
  recorded: number;
  failed: number;
  /** The first few failures, for the log. */
  errors: string[];
}

/**
 * The daily run (the API's upkeep, or the worker): anchors every workspace with events since its last
 * anchor and none today, then retries Rekor for anchors that don't have their entry yet.
 */
export async function anchorAll(db: Db, vault: AuditVault, now = new Date()): Promise<AnchorRunResult> {
  const out: AnchorRunResult = { anchored: 0, recorded: 0, failed: 0, errors: [] };
  const fail = (what: string, e: unknown) => {
    out.failed++;
    if (out.errors.length < 5) out.errors.push(`${what}: ${e instanceof Error ? e.message : String(e)}`);
  };
  const due = rowsOf<{ workspace_id: string }>(
    await db.execute(sql`SELECT workspace_id FROM triage_unanchored_workspaces(${utcDay(now)})`),
  );
  for (const { workspace_id } of due) {
    try {
      const row = await anchorWorkspace(db, workspace_id, vault, now);
      if (row) out.anchored++;
      if (row?.rekorUuid) out.recorded++;
    } catch (e) {
      fail(`workspace ${workspace_id}`, e);
    }
  }
  if (vault.rekor) {
    const pending = rowsOf<{ id: string; workspace_id: string }>(
      await db.execute(sql`SELECT id, workspace_id FROM triage_rekor_pending()`),
    );
    for (const p of pending) {
      const row = await recordInRekor(db, p.workspace_id, p.id, vault).catch((e: unknown) => {
        fail(`anchor ${p.id}`, e);
        return undefined;
      });
      if (row?.rekorUuid) out.recorded++;
      else if (row) fail(`anchor ${p.id}`, row.rekorError ?? "Rekor recorded nothing");
    }
  }
  return out;
}

export interface AnchorCheck {
  id: string;
  day: string;
  from: number;
  to: number;
  count: number;
  root: string;
  keyId: string;
  createdAt: string;
  /** The events in the range still hash to the signed root, and the last one is the signed head. */
  eventsMatch: boolean;
  /** The row says what the signed statement says. */
  statementMatches: boolean;
  signatureValid: boolean;
  /** It names the previous anchor's root, and its range starts where that one ended. */
  linked: boolean;
  rekor: (RekorCheck & { url: string | null; integratedTime: string | null }) | null;
  rekorError: string | null;
  ok: boolean;
  problems: string[];
}

/** Checks each anchor against the events as they are now, its signature, its link and its Rekor entry. */
export async function checkAnchors(tx: Tx, workspaceId: string, vault: AuditVault): Promise<AnchorCheck[]> {
  const anchors = await tx
    .select()
    .from(auditAnchors)
    .where(eq(auditAnchors.workspaceId, workspaceId))
    .orderBy(asc(auditAnchors.fromSeq));
  const out: AnchorCheck[] = [];
  let prev: AnchorRow | undefined;
  for (const a of anchors) {
    const problems: string[] = [];
    const events = await eventsBetween(tx, workspaceId, a.fromSeq, a.toSeq);
    const root = merkleRoot(events.map((e) => fromHex(e.hash)));
    const eventsMatch =
      events.length === a.count &&
      equalBytes(root, fromHex(a.merkleRoot)) &&
      events[events.length - 1]?.hash === a.chainHead;
    if (!eventsMatch)
      problems.push(`events ${a.fromSeq}–${a.toSeq} no longer hash to the root signed on ${a.day}`);
    let statementMatches = false;
    try {
      const s = JSON.parse(a.statement) as AnchorStatement;
      statementMatches =
        s.kind === ANCHOR_KIND &&
        s.workspace === workspaceId &&
        s.day === a.day &&
        s.from === a.fromSeq &&
        s.to === a.toSeq &&
        s.count === a.count &&
        s.root === a.merkleRoot &&
        s.head === a.chainHead &&
        s.previous === a.previousRoot &&
        s.key === a.keyId;
    } catch {
      statementMatches = false;
    }
    if (!statementMatches) problems.push("the anchor's columns differ from the statement it signed");
    const key = vault.trusted.get(a.keyId);
    const signatureValid = key
      ? await verifySignature(fromB64(a.signature), encoder.encode(a.statement), key)
      : false;
    if (!key) problems.push(`it was signed with key ${a.keyId}, which isn't trusted here`);
    else if (!signatureValid) problems.push("its signature doesn't verify");
    const linked = prev
      ? a.previousRoot === prev.merkleRoot && a.fromSeq === prev.toSeq + 1
      : a.previousRoot === null && a.fromSeq === 1;
    if (!linked) problems.push("it doesn't follow on from the anchor before it");
    let rekor: AnchorCheck["rekor"] = null;
    if (a.rekorUuid && a.rekorBody && key) {
      const check = checkRekorEntry(
        {
          uuid: a.rekorUuid,
          logIndex: a.rekorLogIndex ?? -1,
          integratedTime: Math.floor((a.rekorIntegratedTime?.getTime() ?? 0) / 1000),
          logId: a.rekorLogId ?? "",
          body: a.rekorBody,
          set: a.rekorSet,
          proof: (a.rekorProof as RekorEntry["proof"]) ?? null,
        },
        { statement: a.statement, signature: a.signature, publicKey: key },
        vault.rekorKey,
      );
      problems.push(...check.reasons.map((r) => `Rekor: ${r}`));
      rekor = {
        ...check,
        url: a.rekorUrl,
        integratedTime: a.rekorIntegratedTime?.toISOString() ?? null,
      };
    }
    out.push({
      id: a.id,
      day: a.day,
      from: a.fromSeq,
      to: a.toSeq,
      count: a.count,
      root: a.merkleRoot,
      keyId: a.keyId,
      createdAt: a.createdAt.toISOString(),
      eventsMatch,
      statementMatches,
      signatureValid,
      linked,
      rekor,
      rekorError: a.rekorError,
      ok: problems.length === 0,
      problems,
    });
    prev = a;
  }
  return out;
}

export interface EventProof {
  seq: number;
  hash: string;
  anchored: boolean;
  anchor?: { id: string; day: string; from: number; to: number; root: string; rekorUuid: string | null };
  /** The event's position in its anchor's tree, and the tree's size. */
  index?: number;
  size?: number;
  /** The audit path, sibling first. */
  path?: string[];
  /** The path leads from the event's hash to the anchor's signed root. */
  holds?: boolean;
}

/** The proof that event `seq` is in its anchor's tree. */
export async function eventProof(tx: Tx, workspaceId: string, seq: number): Promise<EventProof | null> {
  const [e] = await tx
    .select({ seq: auditEvents.seq, hash: auditEvents.hash })
    .from(auditEvents)
    .where(and(eq(auditEvents.workspaceId, workspaceId), eq(auditEvents.seq, seq)));
  if (!e) return null;
  const [a] = await tx
    .select()
    .from(auditAnchors)
    .where(
      and(
        eq(auditAnchors.workspaceId, workspaceId),
        lte(auditAnchors.fromSeq, seq),
        gte(auditAnchors.toSeq, seq),
      ),
    );
  if (!a) return { seq, hash: e.hash, anchored: false };
  const leaves = (await eventsBetween(tx, workspaceId, a.fromSeq, a.toSeq)).map((x) => fromHex(x.hash));
  const index = seq - a.fromSeq;
  const path = inclusionProof(leaves, index);
  let holds = false;
  try {
    holds = equalBytes(
      rootFromLeafHash(leafHash(fromHex(e.hash)), index, leaves.length, path),
      fromHex(a.merkleRoot),
    );
  } catch {
    holds = false;
  }
  return {
    seq,
    hash: e.hash,
    anchored: true,
    anchor: {
      id: a.id,
      day: a.day,
      from: a.fromSeq,
      to: a.toSeq,
      root: a.merkleRoot,
      rekorUuid: a.rekorUuid,
    },
    index,
    size: leaves.length,
    path: path.map(toHex),
    holds,
  };
}

export interface VaultVerification {
  ok: boolean;
  chain: Awaited<ReturnType<typeof verifyAudit>>;
  anchors: AnchorCheck[];
  /** Events after the last anchor: the next run anchors them. */
  unanchored: { from: number; to: number; count: number } | null;
  key: { id: string; publicKeyPem: string };
}

/** The verify page's answer: the chain recomputed from the first event, then every anchor. */
export async function verifyVault(
  tx: Tx,
  workspaceId: string,
  vault: AuditVault,
): Promise<VaultVerification> {
  const chain = await verifyAudit(tx, workspaceId);
  const anchors = await checkAnchors(tx, workspaceId, vault);
  const last = anchors[anchors.length - 1];
  const from = (last?.to ?? 0) + 1;
  const unanchored = chain.events >= from ? { from, to: chain.events, count: chain.events - from + 1 } : null;
  return {
    ok: chain.ok && anchors.every((a) => a.ok),
    chain,
    anchors,
    unanchored,
    key: { id: vault.key.id, publicKeyPem: publicKeyPem(vault.key.publicKey) },
  };
}

/** Anchors without a Rekor entry yet (for the pending list); not used across workspaces. */
export const pendingInRekor = (tx: Tx, workspaceId: string) =>
  tx
    .select({ id: auditAnchors.id, day: auditAnchors.day })
    .from(auditAnchors)
    .where(and(eq(auditAnchors.workspaceId, workspaceId), isNull(auditAnchors.rekorUuid)));
