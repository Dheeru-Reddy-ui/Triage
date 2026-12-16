/**
 * Workspaces and what each one owns for access: API tokens, BYOK model keys (envelope-encrypted),
 * quota overrides. Every table with `workspace_id` is a tenant table: RLS enabled and forced
 * (ADR-005, migration 0001).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations, users } from "./auth";
import { at, bytea, pk } from "./types";

/** A workspace is the tenant: the RLS boundary. Directory table, reached through membership. */
export const workspaces = pgTable(
  "workspaces",
  {
    id: pk(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    /** A per-visitor demo workspace, deleted after `expiresAt` (plan P6). */
    demo: boolean("demo").notNull().default(false),
    expiresAt: at("expires_at"),
    /**
     * Where the workspace's code may go (D.7): public (any free provider), trusted (providers whose
     * terms rule out training) or local (nothing leaves the machine). New workspaces start trusted.
     */
    dataMode: text("data_mode").notNull().default("trusted"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("workspaces_org_slug_uq").on(t.organizationId, t.slug),
    index("workspaces_demo_expiry_idx").on(t.expiresAt).where(sql`${t.demo}`),
    check("workspaces_data_mode_ck", sql`${t.dataMode} in ('public', 'trusted', 'local')`),
  ],
);

/** Plan per organization (B.4): free, team or enterprise. No payment integration. */
export const orgPlans = pgTable(
  "org_plans",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    plan: text("plan").notNull().default("free"),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [check("org_plans_plan_ck", sql`${t.plan} in ('free', 'team', 'enterprise')`)],
);

/** TRiage API tokens (D.9): only the SHA-256 of the token is stored. */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: pk(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The token's first characters, for recognizing it in a list. */
    prefix: text("prefix").notNull(),
    hash: text("hash").notNull().unique(),
    scopes: text("scopes").array().notNull(),
    ratePerMinute: integer("rate_per_minute").notNull().default(120),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: at("created_at").notNull().defaultNow(),
    expiresAt: at("expires_at"),
    lastUsedAt: at("last_used_at"),
    revokedAt: at("revoked_at"),
  },
  (t) => [index("api_tokens_workspace_idx").on(t.workspaceId)],
);

/** The workspace's data key, wrapped by TRIAGE_MASTER_KEY (AES-256-GCM): envelope encryption, D.9. */
export const workspaceKeys = pgTable("workspace_keys", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  wrapped: bytea("wrapped").notNull(),
  /** Which master key wrapped it: rotating the master key re-wraps data keys, never provider keys. */
  kekId: text("kek_id").notNull().default("kek-1"),
  createdAt: at("created_at").notNull().defaultNow(),
});

/**
 * BYOK model keys, encrypted with the workspace's data key. Never logged, never returned. Removing or
 * replacing a key deletes its row, so no ciphertext of an old key lingers. Hosted providers only: a
 * per-workspace endpoint URL would let the server be pointed anywhere (SSRF).
 */
export const providerKeys = pgTable(
  "provider_keys",
  {
    id: pk(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    label: text("label"),
    sealed: bytea("sealed").notNull(),
    last4: text("last4").notNull(),
    /** The model the 1-token check called. */
    validatedModel: text("validated_model"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("provider_keys_workspace_provider_uq").on(t.workspaceId, t.provider),
    check("provider_keys_provider_ck", sql`${t.provider} in ('nvidia', 'groq', 'openrouter', 'zai')`),
  ],
);

/** Per-workspace overrides of the plan's daily limits. */
export const quotas = pgTable(
  "quotas",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    dailyLimit: integer("daily_limit").notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.kind] })],
);
