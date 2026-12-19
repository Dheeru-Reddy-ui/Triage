/**
 * The compliance vault (plan G.2, P9): the audit log's signed anchors, the policy pack and every
 * decision it made, policy backtests and evidence packs. All tenant tables: RLS enabled and forced
 * (migration 0005). Anchors, decisions and packs are append-only for the app.
 */

import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { releases } from "./releases";
import { workspaces } from "./tenancy";
import { at, bytea, pk } from "./types";

const workspace = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

/**
 * One signed anchor per workspace and UTC day (ADR-024): a Merkle tree over the hashes of the events
 * since the previous anchor, its root and the chain's head signed with TRiage's Ed25519 key, and,
 * when a Rekor log is configured, the entry that records the signed statement there.
 */
export const auditAnchors = pgTable(
  "audit_anchors",
  {
    id: pk(),
    workspaceId: workspace(),
    /** The UTC day the anchor was made (YYYY-MM-DD). */
    day: text("day").notNull(),
    fromSeq: bigint("from_seq", { mode: "number" }).notNull(),
    toSeq: bigint("to_seq", { mode: "number" }).notNull(),
    count: integer("count").notNull(),
    /** RFC 6962 tree head over the events' hashes, hex. */
    merkleRoot: text("merkle_root").notNull(),
    /** The hash of event `to_seq`: it commits to every event before it. */
    chainHead: text("chain_head").notNull(),
    previousRoot: text("previous_root"),
    /** The canonical JSON that was signed. */
    statement: text("statement").notNull(),
    /** Ed25519 signature over the statement, base64. */
    signature: text("signature").notNull(),
    keyId: text("key_id").notNull(),
    rekorUrl: text("rekor_url"),
    rekorUuid: text("rekor_uuid"),
    rekorLogIndex: bigint("rekor_log_index", { mode: "number" }),
    /** The log's id (SHA-256 of its public key), which its signed entry timestamp covers. */
    rekorLogId: text("rekor_log_id"),
    rekorIntegratedTime: at("rekor_integrated_time"),
    /** The entry as the log canonicalised it (base64): the leaf its proof is for. */
    rekorBody: text("rekor_body"),
    rekorProof: jsonb("rekor_proof"),
    /** The log's signed entry timestamp, base64. */
    rekorSet: text("rekor_set"),
    rekorError: text("rekor_error"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("audit_anchors_day_uq").on(t.workspaceId, t.day),
    uniqueIndex("audit_anchors_from_uq").on(t.workspaceId, t.fromSeq),
  ],
);

/**
 * The workspace's own versions of policy modules (ADR-025). The pack in force is TRiage's built-in
 * pack with each path's latest active version laid over it. `path` is the module's place in the
 * pack, e.g. `triage/controls/sod.rego` or `triage/config/data.json`.
 */
export const policies = pgTable(
  "policies",
  {
    id: pk(),
    workspaceId: workspace(),
    path: text("path").notNull(),
    version: integer("version").notNull(),
    /** Rego source, or JSON for a data document. */
    source: text("source").notNull(),
    /** SHA-256 of the source (with OPA's WASM build, of the compiled module). */
    sourceHash: text("source_hash").notNull(),
    /** draft, active or retired. */
    status: text("status").notNull(),
    /** The pack's tests when this version was saved: passed, failed, results. */
    tests: jsonb("tests"),
    message: text("message"),
    createdBy: text("created_by").notNull(),
    createdByName: text("created_by_name"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("policies_path_version_uq").on(t.workspaceId, t.path, t.version),
    check("policies_status_ck", sql`${t.status} in ('draft', 'active', 'retired')`),
  ],
);

/** Each time the pack was asked: the input, the answer and the pack it came from. */
export const policyDecisions = pgTable(
  "policy_decisions",
  {
    id: pk(),
    workspaceId: workspace(),
    releaseId: uuid("release_id").references(() => releases.id, { onDelete: "cascade" }),
    /** approve, override or deploy. */
    point: text("point").notNull(),
    stageId: text("stage_id"),
    actorId: text("actor_id"),
    actorName: text("actor_name"),
    allow: boolean("allow").notNull(),
    deny: jsonb("deny").notNull(),
    warn: jsonb("warn").notNull(),
    input: jsonb("input").notNull(),
    inputHash: text("input_hash").notNull(),
    /** The pack: SHA-256 over its modules' paths and hashes. */
    packHash: text("pack_hash").notNull(),
    versions: jsonb("versions").notNull(),
    durationMs: integer("duration_ms").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("policy_decisions_workspace_created_idx").on(t.workspaceId, t.createdAt),
    index("policy_decisions_release_idx").on(t.releaseId),
  ],
);

/** A pack (usually a draft) replayed over the recorded decisions of a period. */
export const backtests = pgTable(
  "backtests",
  {
    id: pk(),
    workspaceId: workspace(),
    fromAt: at("from_at").notNull(),
    toAt: at("to_at").notNull(),
    packHash: text("pack_hash").notNull(),
    /** The modules the backtest replaced, with their sources' hashes. */
    changes: jsonb("changes").notNull(),
    decisions: integer("decisions").notNull(),
    denied: integer("denied").notNull(),
    newlyDenied: integer("newly_denied").notNull(),
    newlyAllowed: integer("newly_allowed").notNull(),
    /** Per rule: how many decisions it would deny or warn on. */
    byRule: jsonb("by_rule").notNull(),
    /** A few decisions whose answer changes, with what changed. */
    samples: jsonb("samples").notNull(),
    errors: integer("errors").notNull().default(0),
    durationMs: integer("duration_ms").notNull(),
    createdBy: text("created_by").notNull(),
    createdByName: text("created_by_name"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [index("backtests_workspace_created_idx").on(t.workspaceId, t.createdAt)],
);

/** A release's evidence bundle as built: the zip, its files' hashes and TRiage's signature. */
export const evidencePacks = pgTable(
  "evidence_packs",
  {
    id: pk(),
    workspaceId: workspace(),
    releaseId: uuid("release_id")
      .notNull()
      .references(() => releases.id, { onDelete: "cascade" }),
    manifestHash: text("manifest_hash"),
    /** SHA-256 of the pack's manifest.json, the document that is signed. */
    packHash: text("pack_hash").notNull(),
    signature: text("signature").notNull(),
    keyId: text("key_id").notNull(),
    files: jsonb("files").notNull(),
    bundle: bytea("bundle").notNull(),
    bytes: integer("bytes").notNull(),
    createdBy: text("created_by").notNull(),
    createdByName: text("created_by_name"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [index("evidence_packs_release_idx").on(t.releaseId, t.createdAt)],
);
