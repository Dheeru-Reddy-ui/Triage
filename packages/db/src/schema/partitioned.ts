/**
 * Event tables partitioned by month (plan P6). Drizzle can't declare partitioned tables, so migration
 * 0001 creates them by hand and drizzle-kit never sees this file (drizzle.config.ts); these
 * definitions exist for typed queries. Partitions come from `triage_ensure_partitions`.
 */
import { bigint, integer, jsonb, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { at } from "./types";

/** Metered use: reviews, AI reviews by key source, API calls. Quotas count from here. */
export const usageEvents = pgTable(
  "usage_events",
  {
    id: uuid("id").notNull().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    kind: text("kind").notNull(),
    units: integer("units").notNull().default(1),
    /** shared, byok or none. */
    keySource: text("key_source"),
    provider: text("provider"),
    model: text("model"),
    actorType: text("actor_type"),
    actorId: text("actor_id"),
    meta: jsonb("meta"),
  },
  (t) => [primaryKey({ columns: [t.id, t.createdAt] })],
);

/** The audit log: one hash chain per workspace (ADR-007). P9 anchors it in Rekor. */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").notNull().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    actorName: text("actor_name"),
    action: text("action").notNull(),
    subjectType: text("subject_type"),
    subjectId: text("subject_id"),
    data: jsonb("data").notNull(),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [primaryKey({ columns: [t.id, t.createdAt] })],
);
