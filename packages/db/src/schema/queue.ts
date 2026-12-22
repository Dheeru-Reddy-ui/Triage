import { index, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./tenancy";
import { at, pk } from "./types";
export const reviewJobs = pgTable(
  "review_jobs",
  {
    id: pk(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    change: text("change").notNull(),
    target: text("target").notNull(),
    actorId: text("actor_id").notNull(),
    actorType: text("actor_type").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    availableAt: at("available_at").notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    reviewId: uuid("review_id"),
  },
  (t) => [index("jobs_due").on(t.workspaceId, t.availableAt)],
);
