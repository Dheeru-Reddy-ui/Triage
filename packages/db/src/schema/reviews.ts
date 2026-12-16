/** Reviews and what they produced (G.2): findings, the agent's steps and the citations it kept. */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "./tenancy";
import { at, pk } from "./types";

const workspace = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

export const reviews = pgTable(
  "reviews",
  {
    id: pk(),
    workspaceId: workspace(),
    /** What was reviewed: `{ kind: "transport", id, system }`, a pull request, an iFlow. */
    target: jsonb("target").notNull(),
    decision: text("decision").notNull(),
    risk: real("risk"),
    needsHuman: boolean("needs_human").notNull().default(false),
    model: text("model"),
    provider: text("provider"),
    promptHash: text("prompt_hash"),
    cacheKey: text("cache_key"),
    /** ui, api, demo, github, cli or mcp. */
    via: text("via").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    durationMs: integer("duration_ms"),
    /** The full review as the API returned it. */
    result: jsonb("result").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("reviews_workspace_created_idx").on(t.workspaceId, t.createdAt),
    check("reviews_decision_ck", sql`${t.decision} in ('PASS', 'WARN', 'BLOCK')`),
  ],
);

export const findings = pgTable(
  "findings",
  {
    id: pk(),
    workspaceId: workspace(),
    reviewId: uuid("review_id")
      .notNull()
      .references(() => reviews.id, { onDelete: "cascade" }),
    check: text("check").notNull(),
    severity: text("severity").notNull(),
    object: text("object"),
    line: integer("line"),
    /** rule, ai or verified_ai. */
    source: text("source").notNull(),
    message: text("message").notNull(),
    data: jsonb("data"),
  },
  (t) => [
    index("findings_review_idx").on(t.workspaceId, t.reviewId),
    check("findings_source_ck", sql`${t.source} in ('rule', 'ai', 'verified_ai')`),
  ],
);

export const agentSteps = pgTable(
  "agent_steps",
  {
    id: pk(),
    workspaceId: workspace(),
    reviewId: uuid("review_id")
      .notNull()
      .references(() => reviews.id, { onDelete: "cascade" }),
    step: integer("step").notNull(),
    tool: text("tool").notNull(),
    input: jsonb("input"),
    ok: boolean("ok").notNull(),
    valid: boolean("valid").notNull().default(true),
    summary: text("summary"),
    ms: integer("ms"),
  },
  (t) => [index("agent_steps_review_idx").on(t.workspaceId, t.reviewId)],
);

export const citations = pgTable(
  "citations",
  {
    id: pk(),
    workspaceId: workspace(),
    findingId: uuid("finding_id")
      .notNull()
      .references(() => findings.id, { onDelete: "cascade" }),
    /** `OBJECT:line` or a tool reference, as the agent cited it. */
    ref: text("ref").notNull(),
    quote: text("quote"),
    held: boolean("held").notNull(),
  },
  (t) => [index("citations_finding_idx").on(t.workspaceId, t.findingId)],
);

/** The head of each workspace's audit hash chain: serializes appends (FOR UPDATE). */
export const auditHeads = pgTable("audit_heads", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  seq: bigint("seq", { mode: "number" }).notNull(),
  hash: text("hash").notNull(),
});
