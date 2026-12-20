/**
 * Integration Suite and BTP governance (plan G.2, P11, M6): the parameter manager's values for each
 * iFlow and stage, and the artifact versions kept for backup and rollback. Tenant tables: RLS
 * enabled and forced (migration 0007).
 */
import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { deployments } from "./releases";
import { workspaces } from "./tenancy";
import { at, pk } from "./types";

const workspace = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

/**
 * An externalized parameter's value for one stage, set in the parameter manager. It replaces what
 * the stage's tenant holds for that iFlow; a credential parameter holds the name of a security
 * artifact (a credential alias), never a secret.
 */
export const integrationParameters = pgTable(
  "integration_parameters",
  {
    workspaceId: workspace(),
    iflow: text("iflow").notNull(),
    system: text("system").notNull(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedByName: text("updated_by_name"),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.iflow, t.system, t.key] })],
);

/**
 * A copy of what a stage ran before a deploy replaced it: the artifact's content (the iFlow model,
 * the MTA descriptor and its files) and the parameter values in effect, hashed. A rollback restores
 * it and checks the hash; a backup is never rewritten (migration 0007).
 */
export const artifactBackups = pgTable(
  "artifact_backups",
  {
    id: pk(),
    workspaceId: workspace(),
    kind: text("kind").notNull(),
    ref: text("ref").notNull(),
    version: text("version").notNull(),
    system: text("system").notNull(),
    /** SHA-256 of the canonical JSON of `content`. */
    hash: text("hash").notNull(),
    content: jsonb("content").notNull(),
    /** The deploy that replaced it. */
    deploymentId: uuid("deployment_id")
      .notNull()
      .references(() => deployments.id, { onDelete: "cascade" }),
    /** The workflow's key: a retried deploy finds its backup and takes no second one. */
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("artifact_backups_key_uq").on(t.workspaceId, t.idempotencyKey),
    index("artifact_backups_ref_idx").on(t.workspaceId, t.kind, t.ref, t.createdAt),
    check("artifact_backups_kind_ck", sql`${t.kind} in ('cpi_package', 'mta_archive')`),
  ],
);
