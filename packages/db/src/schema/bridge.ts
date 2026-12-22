import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { reviews } from "./reviews";
import { workspaces } from "./tenancy";
import { at, pk } from "./types";

const workspace = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
export const bridgeAgents = pgTable(
  "bridge_agents",
  {
    id: pk(),
    workspaceId: workspace(),
    tokenHash: text("token_hash").notNull(),
    system: text("system").notNull(),
    package: text("package").notNull(),
    cases: jsonb("cases").$type<{ transport: string; expected?: "PASS" | "WARN" | "BLOCK" }[]>().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    expiresAt: at("expires_at").notNull(),
    revokedAt: at("revoked_at"),
    lastSeen: at("last_seen"),
  },
  (t) => [index("bridge_agents_workspace").on(t.workspaceId)],
);
export const bridgeRuns = pgTable(
  "bridge_runs",
  {
    id: pk(),
    workspaceId: workspace(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => bridgeAgents.id, { onDelete: "cascade" }),
    fingerprint: text("fingerprint").notNull(),
    transport: text("transport").notNull(),
    observedAt: at("observed_at").notNull(),
    completedAt: at("completed_at").notNull(),
    qa: uuid("qa")
      .notNull()
      .references(() => reviews.id, { onDelete: "cascade" }),
    prod: uuid("prod")
      .notNull()
      .references(() => reviews.id, { onDelete: "cascade" }),
    checks: jsonb("checks").notNull(),
    verdict: text("verdict").notNull(),
  },
  (t) => [
    uniqueIndex("bridge_once").on(t.agentId, t.fingerprint),
    index("bridge_runs_time").on(t.workspaceId, t.completedAt),
  ],
);
