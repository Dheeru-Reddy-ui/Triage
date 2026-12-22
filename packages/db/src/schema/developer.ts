import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./tenancy";
import { at, bytea, pk } from "./types";

const columns = () => ({
  id: pk(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  createdAt: at("created_at").notNull().defaultNow(),
});
export const apiKeysUsed = pgTable(
  "api_keys_used",
  {
    ...columns(),
    key: text("key").notNull(),
    digest: text("digest").notNull(),
    response: bytea("response"),
    status: integer("status"),
  },
  (t) => [uniqueIndex("workspace_request").on(t.workspaceId, t.key)],
);
export const webhooks = pgTable("webhooks", {
  ...columns(),
  url: text("url").notNull(),
  secret: bytea("secret").notNull(),
  disabledAt: at("disabled_at"),
});
export const deliveries = pgTable(
  "webhook_deliveries",
  {
    ...columns(),
    hookId: uuid("hook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    payload: text("payload").notNull(),
    replayOf: uuid("replay_of"),
    attempts: integer("attempts").default(0).notNull(),
    status: text("status").default("queued").notNull(),
    httpStatus: integer("http_status"),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("hook_time").on(t.workspaceId, t.hookId, t.createdAt),
    // The dispatcher polls for these every few seconds.
    index("delivery_queued").on(t.workspaceId, t.createdAt).where(sql`${t.status} = 'queued'`),
  ],
);
export const importedChanges = pgTable(
  "imported_changes",
  {
    ...columns(),
    ref: text("ref").notNull(),
    description: text("description").notNull(),
    author: text("author").notNull(),
    ticket: text("ticket").notNull(),
  },
  (t) => [uniqueIndex("imported_ref").on(t.workspaceId, t.ref)],
);
export const ticketLinks = pgTable(
  "ticket_links",
  {
    ...columns(),
    ref: text("ref").notNull(),
    provider: text("provider").notNull(),
    ticket: text("ticket").notNull(),
    status: text("status").notNull(),
    syncedAt: at("synced_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("ticket_ref").on(t.workspaceId, t.ref)],
);
