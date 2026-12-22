import { integer, jsonb, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { workspaces } from "./tenancy";
import { at } from "./types";

const workspace = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
export const driftScans = pgTable(
  "drift_scans",
  {
    workspaceId: workspace(),
    hour: at("hour").notNull(),
    scannedAt: at("scanned_at").notNull(),
    comparisons: jsonb("comparisons").notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.hour] })],
);

export const digestSubscriptions = pgTable(
  "digest_subscriptions",
  {
    workspaceId: workspace(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    subscribedAt: at("subscribed_at").notNull(),
    sentThrough: at("sent_through"),
    leaseUntil: at("lease_until"),
    attempts: integer("attempts").notNull().default(0),
    attemptWeek: at("attempt_week"),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);
