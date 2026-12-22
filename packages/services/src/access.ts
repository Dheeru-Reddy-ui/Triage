/**
 * Roles and permissions (plan P6): Better Auth's organization resources plus TRiage's own. One map
 * serves both the organization plugin (who may invite, change roles) and the API's route checks.
 */
import { createAccessControl, type Role } from "better-auth/plugins/access";
import { defaultStatements } from "better-auth/plugins/organization/access";

export const statement = {
  ...defaultStatements,
  reviews: ["read", "write"],
  changes: ["read", "write"],
  releases: ["read", "write", "approve", "deploy"],
  policies: ["read", "write"],
  audit: ["read"],
  evals: ["read"],
  tests: ["write"],
  signals: ["write"],
  tokens: ["manage"],
  keys: ["manage"],
  workspaces: ["manage"],
} as const;

type Statement = typeof statement;

/** What each app permission lets someone do, for refusals people can read. */
export const ACTIONS: Partial<Record<Permission, string>> = {
  "reviews:read": "read reviews",
  "reviews:write": "start reviews",
  "changes:read": "read changes",
  "changes:write": "add or edit changes",
  "releases:read": "read releases",
  "releases:write": "build releases",
  "releases:approve": "approve releases",
  "releases:deploy": "deploy releases",
  "policies:read": "read policies",
  "policies:write": "change policies",
  "audit:read": "read the audit log",
  "evals:read": "read evaluations",
  "tests:write": "attach test evidence",
  "signals:write": "ingest SAP incident signals",
  "tokens:manage": "manage API tokens",
  "keys:manage": "manage model keys",
  "workspaces:manage": "change workspace settings",
};
type Grants = { [K in keyof Statement]?: ReadonlyArray<Statement[K][number]> };

export const ROLES = ["admin", "release_manager", "developer", "qa", "cab", "auditor"] as const;
export type RoleName = (typeof ROLES)[number];

const read = {
  reviews: ["read"],
  changes: ["read"],
  releases: ["read"],
  policies: ["read"],
  evals: ["read"],
} as const;

const GRANTS: Record<RoleName, Grants> = {
  // Kiran (Basis/admin): everything, including members, policies and model keys.
  admin: Object.fromEntries(Object.entries(statement).map(([k, v]) => [k, [...v]])) as Grants,
  // Meera: builds releases, books windows, deploys.
  release_manager: {
    signals: ["write"],
    ...read,
    reviews: ["read", "write"],
    changes: ["read", "write"],
    releases: ["read", "write", "deploy"],
    audit: ["read"],
    tokens: ["manage"],
    team: ["create", "update"],
  },
  // Priya: reviews her changes, from the app, the CLI or her editor.
  developer: { ...read, reviews: ["read", "write"], changes: ["read", "write"], tokens: ["manage"] },
  // Sara: attaches test evidence.
  qa: { ...read, tests: ["write"], tokens: ["manage"] },
  // Arjun: approves.
  cab: { ...read, releases: ["read", "approve"], audit: ["read"] },
  // Daniel: reads everything, changes nothing.
  auditor: { ...read, audit: ["read"] },
};

export const ac = createAccessControl(statement);
// biome-ignore lint/suspicious/noExplicitAny: Better Auth's own option type is Role<any>.
export const roles = {} as Record<RoleName, Role<any>>;
for (const r of ROLES) roles[r] = ac.newRole(GRANTS[r] as never);

/** `resource:action`, for example `reviews:write`. */
export type Permission = {
  [K in keyof Statement]: `${K & string}:${Statement[K][number]}`;
}[keyof Statement];

export const isRole = (r: string): r is RoleName => (ROLES as readonly string[]).includes(r);

export function permissionsOf(role: string): Set<Permission> {
  const g = isRole(role) ? GRANTS[role] : {};
  return new Set(
    Object.entries(g).flatMap(([resource, actions]) =>
      (actions ?? []).map((a) => `${resource}:${a}` as Permission),
    ),
  );
}

/**
 * What an API token may carry (D.9). Managing members, tokens or keys, approving and deploying stay
 * with people: a token can't mint tokens, and approvals need a passkey (P9).
 */
export const TOKEN_SCOPES = [
  "reviews:read",
  "reviews:write",
  "changes:read",
  "changes:write",
  "releases:read",
  "releases:write",
  "policies:read",
  "audit:read",
  "evals:read",
  "tests:write",
  "signals:write",
] as const satisfies readonly Permission[];
export type Scope = (typeof TOKEN_SCOPES)[number];

export const isScope = (s: string): s is Scope => (TOKEN_SCOPES as readonly string[]).includes(s);
