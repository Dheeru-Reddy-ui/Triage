import { pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./tenancy";
import { at, pk } from "./types";

// Pending items come from successful imports. Accepted project revisions are append-only.
export const retrofitItems = pgTable(
  "retrofit_items",
  {
    id: pk(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    change: text("change").notNull(),
    object: text("object").notNull(),
    target: text("target").notNull(),
    revision: text("revision").notNull(),
    /** Null when the object has no single source, such as customizing or a deletion handled by hand. */
    source: text("source"),
    maintenance: text("maintenance"),
    /** auto, semi or reviewed merges; manual: handled by a person; superseded: a newer change was already in. */
    method: text("method").notNull(),
    /** What the person did, for a manual resolution. */
    note: text("note"),
    actor: text("actor").notNull(),
    mergedAt: at("merged_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("retrofit_once").on(t.workspaceId, t.target, t.change, t.object)],
);
