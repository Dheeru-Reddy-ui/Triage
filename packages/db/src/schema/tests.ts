import { integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { releases } from "./releases";
import { workspaces } from "./tenancy";
import { at, pk } from "./types";

const workspace = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const release = () =>
  uuid("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" });

// Content-addressed definitions preserve the names and coverage QA actually reviewed.
export const testCases = pgTable(
  "test_cases",
  {
    id: pk(),
    workspaceId: workspace(),
    digest: text("digest").notNull(),
    definition: jsonb("definition").notNull(),
  },
  (t) => [uniqueIndex("test_definition").on(t.workspaceId, t.digest)],
);
export const testImpacts = pgTable(
  "test_impacts",
  {
    id: pk(),
    workspaceId: workspace(),
    releaseId: release(),
    caseId: uuid("case_id")
      .notNull()
      .references(() => testCases.id),
    path: jsonb("path").notNull(),
    itemRef: text("item_ref").notNull(),
  },
  (t) => [uniqueIndex("release_test").on(t.workspaceId, t.releaseId, t.caseId)],
);
export const testRuns = pgTable(
  "test_runs",
  {
    id: pk(),
    workspaceId: workspace(),
    releaseId: release(),
    manifestHash: text("manifest_hash").notNull(),
    revision: integer("revision").notNull(),
    actor: text("actor").notNull(),
    format: text("format").notNull(),
    digest: text("digest").notNull(),
    runs: jsonb("runs").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("report_revision").on(t.workspaceId, t.releaseId, t.revision)],
);
