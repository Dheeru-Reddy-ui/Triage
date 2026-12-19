/**
 * Releases (plan G.2, P8): what a release ships and how far it got (stages, approvals, deployments,
 * rollbacks, overrides), the change calendar (windows, freezes), the integrations that carry
 * approvals to people, and the durable workflow engine's runs and histories (ADR-023). All tenant
 * tables: RLS enabled and forced (migration 0003).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "./tenancy";
import { at, bytea, pk } from "./types";

const workspace = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

export const releases = pgTable(
  "releases",
  {
    id: pk(),
    workspaceId: workspace(),
    name: text("name").notNull(),
    /** normal, or urgent: the short route with a review after. */
    kind: text("kind").notNull().default("normal"),
    status: text("status").notNull().default("draft"),
    /** `{ test, production }` systems. */
    route: jsonb("route").notNull(),
    /** The stages as configured when the release was submitted. */
    stages: jsonb("stages").notNull(),
    /** What approvers approve: items, route and stages, canonical JSON. */
    manifest: jsonb("manifest"),
    manifestHash: text("manifest_hash"),
    /** The change window the release is meant for (the autopilot's proposal sets it). */
    plannedFor: at("planned_for"),
    createdBy: text("created_by").notNull(),
    createdByName: text("created_by_name"),
    /** ui, api or autopilot. */
    via: text("via").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    submittedAt: at("submitted_at"),
    updatedAt: at("updated_at").notNull().defaultNow(),
    finishedAt: at("finished_at"),
  },
  (t) => [
    index("releases_workspace_created_idx").on(t.workspaceId, t.createdAt),
    check("releases_kind_ck", sql`${t.kind} in ('normal', 'urgent')`),
    check(
      "releases_status_ck",
      sql`${t.status} in ('draft', 'running', 'waiting', 'blocked', 'deployed', 'done', 'rejected', 'rolled_back', 'rollback_failed', 'cancelled')`,
    ),
  ],
);

const release = () =>
  uuid("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" });

export const releaseItems = pgTable(
  "release_items",
  {
    id: pk(),
    workspaceId: workspace(),
    releaseId: release(),
    position: integer("position").notNull(),
    kind: text("kind").notNull(),
    /** Transport number, CPI package id or MTA id. */
    ref: text("ref").notNull(),
    version: text("version"),
    title: text("title"),
  },
  (t) => [
    uniqueIndex("release_items_release_ref_uq").on(t.releaseId, t.kind, t.ref),
    check("release_items_kind_ck", sql`${t.kind} in ('transport', 'cpi_package', 'mta_archive')`),
  ],
);

export const releaseStages = pgTable(
  "release_stages",
  {
    workspaceId: workspace(),
    releaseId: release(),
    stageId: text("stage_id").notNull(),
    position: integer("position").notNull(),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("pending"),
    detail: jsonb("detail"),
    startedAt: at("started_at"),
    endedAt: at("ended_at"),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.releaseId, t.stageId] })],
);

/** Who is asked to approve a stage, by when, and what happened while they took their time. */
export const approvalRequests = pgTable(
  "approval_requests",
  {
    workspaceId: workspace(),
    releaseId: release(),
    stageId: text("stage_id").notNull(),
    role: text("role").notNull(),
    dueAt: at("due_at").notNull(),
    /** An urgent fix's review, after the deploy. */
    afterDeploy: boolean("after_deploy").notNull().default(false),
    escalations: integer("escalations").notNull().default(0),
    escalatedTo: text("escalated_to"),
    /** A user the approver handed the request to. */
    delegatedTo: text("delegated_to"),
    delegatedBy: text("delegated_by"),
    status: text("status").notNull().default("open"),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.releaseId, t.stageId] }),
    check("approval_requests_status_ck", sql`${t.status} in ('open', 'decided', 'closed')`),
  ],
);

export const approvals = pgTable(
  "approvals",
  {
    id: pk(),
    workspaceId: workspace(),
    releaseId: release(),
    stageId: text("stage_id").notNull(),
    decision: text("decision").notNull(),
    actorId: text("actor_id").notNull(),
    actorName: text("actor_name"),
    role: text("role").notNull(),
    /** ui, phone, slack, teams, email or api. */
    via: text("via").notNull(),
    manifestHash: text("manifest_hash").notNull(),
    comment: text("comment"),
    /** WebAuthn assertion whose challenge is the manifest hash (P9). */
    assertion: jsonb("assertion"),
    /** What the approver attached: test runs, results, a link (P9's test-evidence control). */
    evidence: jsonb("evidence"),
    /** Set when the workflow took the decision; an approval for a stage already decided stays false. */
    counted: boolean("counted").notNull().default(false),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("approvals_release_idx").on(t.releaseId),
    check("approvals_decision_ck", sql`${t.decision} in ('approve', 'reject')`),
  ],
);

export const deployments = pgTable(
  "deployments",
  {
    id: pk(),
    workspaceId: workspace(),
    releaseId: release(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => releaseItems.id, { onDelete: "cascade" }),
    system: text("system").notNull(),
    /** The workflow's key for this deploy: a retried attempt finds its row and changes nothing. */
    idempotencyKey: text("idempotency_key").notNull(),
    kind: text("kind").notNull(),
    ref: text("ref").notNull(),
    version: text("version"),
    status: text("status").notNull(),
    rc: integer("rc"),
    message: text("message"),
    /** What the deploy replaced: object versions for ABAP, the previous version for CPI and MTA. */
    restore: jsonb("restore"),
    /** Engine time of the deploy. */
    deployedAt: at("deployed_at").notNull(),
    rolledBackAt: at("rolled_back_at"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("deployments_key_uq").on(t.workspaceId, t.idempotencyKey),
    index("deployments_release_idx").on(t.releaseId),
    check("deployments_status_ck", sql`${t.status} in ('deployed', 'failed', 'rolled_back')`),
  ],
);

export const rollbacks = pgTable(
  "rollbacks",
  {
    id: pk(),
    workspaceId: workspace(),
    releaseId: release(),
    deploymentId: uuid("deployment_id")
      .notNull()
      .references(() => deployments.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    result: jsonb("result"),
    at: at("at").notNull(),
  },
  (t) => [uniqueIndex("rollbacks_key_uq").on(t.workspaceId, t.idempotencyKey)],
);

/** A person's justification for going past a block, a window or a freeze. */
export const overrides = pgTable(
  "overrides",
  {
    id: pk(),
    workspaceId: workspace(),
    releaseId: release(),
    stageId: text("stage_id").notNull(),
    kind: text("kind").notNull(),
    actorId: text("actor_id").notNull(),
    actorName: text("actor_name"),
    justification: text("justification").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [check("overrides_kind_ck", sql`${t.kind} in ('block', 'window')`)],
);

export const changeWindows = pgTable("change_windows", {
  id: pk(),
  workspaceId: workspace(),
  name: text("name").notNull(),
  /** Systems it applies to; empty means all. */
  systems: text("systems").array().notNull(),
  /** 0 = Sunday … 6 = Saturday. */
  days: integer("days").array().notNull(),
  start: text("start").notNull(),
  durationMinutes: integer("duration_minutes").notNull(),
  timeZone: text("time_zone").notNull(),
  createdBy: text("created_by"),
  createdByName: text("created_by_name"),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const freezes = pgTable(
  "freezes",
  {
    id: pk(),
    workspaceId: workspace(),
    systems: text("systems").array().notNull(),
    startsAt: at("starts_at").notNull(),
    endsAt: at("ends_at").notNull(),
    reason: text("reason").notNull(),
    createdBy: text("created_by"),
    createdByName: text("created_by_name"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [check("freezes_range_ck", sql`${t.endsAt} > ${t.startsAt}`)],
);

/**
 * Where approvals go besides the app: a Slack channel (TRiage's Slack app posts there), a Teams
 * incoming webhook (its URL is a secret: sealed with the workspace's data key) or email addresses.
 */
export const integrations = pgTable(
  "integrations",
  {
    id: pk(),
    workspaceId: workspace(),
    kind: text("kind").notNull(),
    /** Non-secret settings: Slack team and channel, email recipients. */
    config: jsonb("config").notNull(),
    sealed: bytea("sealed"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("integrations_workspace_kind_uq").on(t.workspaceId, t.kind),
    check("integrations_kind_ck", sql`${t.kind} in ('slack', 'teams', 'email')`),
  ],
);

/** A TRiage member's account in a chat tool, so a button press there acts as them. */
export const chatIdentities = pgTable(
  "chat_identities",
  {
    id: pk(),
    workspaceId: workspace(),
    provider: text("provider").notNull(),
    teamId: text("team_id").notNull(),
    externalUserId: text("external_user_id").notNull(),
    userId: text("user_id").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("chat_identities_uq").on(t.workspaceId, t.provider, t.teamId, t.externalUserId),
    check("chat_identities_provider_ck", sql`${t.provider} in ('slack', 'teams')`),
  ],
);

/** Messages sent (or not) to people about releases: the record of who was asked when. */
export const notifications = pgTable(
  "notifications",
  {
    id: pk(),
    workspaceId: workspace(),
    releaseId: uuid("release_id").references(() => releases.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    recipient: text("recipient").notNull(),
    subject: text("subject").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull(),
    error: text("error"),
    createdAt: at("created_at").notNull().defaultNow(),
    sentAt: at("sent_at"),
  },
  (t) => [
    index("notifications_release_idx").on(t.releaseId),
    check("notifications_channel_ck", sql`${t.channel} in ('inapp', 'slack', 'teams', 'email')`),
    check("notifications_status_ck", sql`${t.status} in ('sent', 'skipped', 'failed')`),
  ],
);

/** Durable workflow runs (ADR-023). */
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    type: text("type").notNull(),
    status: text("status").notNull(),
    parentId: text("parent_id"),
    parentSeq: integer("parent_seq"),
    processed: integer("processed").notNull().default(0),
    historyLength: integer("history_length").notNull().default(0),
    wakeAt: at("wake_at"),
    leaseOwner: text("lease_owner"),
    leaseUntil: at("lease_until"),
    result: jsonb("result"),
    error: jsonb("error"),
    createdAt: at("created_at").notNull(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("workflow_runs_due_idx").on(t.wakeAt).where(sql`${t.status} = 'running'`),
    check("workflow_runs_status_ck", sql`${t.status} in ('running', 'completed', 'failed', 'stuck')`),
  ],
);

/** A run's history, append-only. */
export const workflowEvents = pgTable(
  "workflow_events",
  {
    workspaceId: workspace(),
    runId: text("run_id")
      .notNull()
      .references(() => workflowRuns.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    /** Engine time of the event. */
    at: at("at").notNull(),
    event: jsonb("event").notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.seq] })],
);
