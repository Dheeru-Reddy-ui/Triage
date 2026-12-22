import {
  doublePrecision,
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
import { at, pk } from "./types";

const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const columns = () => ({
  id: pk(),
  workspaceId: ws(),
  system: text("system").notNull(),
  program: text("program").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
});
export const signals = pgTable(
  "signals",
  {
    ...columns(),
    kind: text("kind").notNull(),
    hour: at("hour").notNull(),
    count: integer("count").notNull(),
    line: integer("line"),
    code: text("code").notNull(),
  },
  (t) => [uniqueIndex("signal_bucket").on(t.workspaceId, t.system, t.program, t.kind, t.code, t.hour)],
);
export const anomalies = pgTable(
  "anomalies",
  {
    ...columns(),
    signalId: uuid("signal_id")
      .notNull()
      .references(() => signals.id, { onDelete: "cascade" }),
    analysis: jsonb("analysis").notNull(),
  },
  (t) => [uniqueIndex("signal_spike").on(t.workspaceId, t.signalId)],
);
export const incidents = pgTable(
  "incidents",
  {
    ...columns(),
    anomalyId: uuid("anomaly_id")
      .notNull()
      .references(() => anomalies.id, { onDelete: "cascade" }),
    embedding: jsonb("embedding").notNull(),
    summary: text("summary").notNull(),
  },
  (t) => [index("incident_time").on(t.workspaceId, t.createdAt)],
);
export const rootCauses = pgTable(
  "root_causes",
  {
    id: pk(),
    workspaceId: ws(),
    incidentId: uuid("incident_id")
      .notNull()
      .references(() => incidents.id, { onDelete: "cascade" }),
    releaseId: uuid("release_id").references(() => releases.id, { onDelete: "set null" }),
    rank: integer("rank").notNull(),
    candidate: jsonb("candidate").notNull(),
  },
  (t) => [uniqueIndex("cause_rank").on(t.workspaceId, t.incidentId, t.rank)],
);
export const riskScores = pgTable(
  "risk_scores",
  {
    id: pk(),
    workspaceId: ws(),
    change: text("change").notNull(),
    target: text("target").notNull(),
    version: text("model_version").notNull(),
    fingerprint: text("fingerprint").notNull(),
    p: doublePrecision("p").notNull(),
    lower: doublePrecision("lower").notNull(),
    upper: doublePrecision("upper").notNull(),
    shap: jsonb("shap").notNull(),
    features: jsonb("features").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("risk_snapshot").on(t.workspaceId, t.change, t.target, t.version, t.fingerprint)],
);
