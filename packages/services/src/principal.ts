/**
 * Who is calling (plan P6): an API token (`Authorization: Bearer trg_live_…`) or a signed-in session,
 * the workspace the request acts in, and what it may do there. A token never does more than its
 * scopes or than its creator's current role, and stops working when its creator leaves. In a demo
 * workspace the persona switcher sets the role.
 */
import type { DataMode } from "@triage/ai";
import type { Db } from "@triage/db";
import { ACTIONS, isRole, type Permission, permissionsOf, type RoleName, type Scope } from "./access";
import type { Auth } from "./auth";
import { DEFAULT_PERSONA, type Persona, personaById } from "./demo";
import { ServiceError } from "./errors";
import type { Plan } from "./plans";
import { authenticateToken } from "./tokens";
import { type Membership, resolveWorkspace, roleIn, workspaceById } from "./workspaces";

export interface WorkspaceContext {
  id: string;
  name: string;
  slug: string;
  organizationId: string;
  organizationName: string;
  plan: Plan;
  demo: boolean;
  dataMode: DataMode;
  expiresAt: string | null;
}

export interface UserPrincipal {
  kind: "user";
  user: { id: string; name: string; email: string; anonymous: boolean };
  /** Absent until the user belongs to an organization. */
  workspace?: WorkspaceContext | undefined;
  /** The role the request acts with: the member's, or in a demo workspace the persona's. */
  role?: RoleName | undefined;
  /** The member's own role. */
  memberRole?: string | undefined;
  persona?: Persona | undefined;
  permissions: Set<Permission>;
}

export interface TokenPrincipal {
  kind: "token";
  token: { id: string; name: string; scopes: Scope[]; ratePerMinute: number };
  createdBy: string;
  workspace: WorkspaceContext;
  permissions: Set<Permission>;
}

export type Principal = UserPrincipal | TokenPrincipal;

export const WORKSPACE_HEADER = "x-workspace-id";
export const WORKSPACE_COOKIE = "triage_workspace";
export const PERSONA_HEADER = "x-triage-persona";
export const PERSONA_COOKIE = "triage_persona";

export function cookieValue(headers: Headers, name: string): string | undefined {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

const context = (m: Omit<Membership, "role">): WorkspaceContext => ({
  id: m.workspaceId,
  name: m.workspaceName,
  slug: m.workspaceSlug,
  organizationId: m.organizationId,
  organizationName: m.organizationName,
  plan: m.plan,
  demo: m.demo,
  dataMode: m.dataMode,
  expiresAt: m.expiresAt,
});

const intersect = (scopes: readonly Scope[], allowed: Set<Permission>) =>
  new Set<Permission>(scopes.filter((s) => allowed.has(s)));

/**
 * The request's principal: undefined when it carries no credentials; a ServiceError (401) when it
 * carries bad ones, so a wrong token is never mistaken for an anonymous request.
 */
export async function resolvePrincipal(
  deps: { db: Db; auth: Auth; now?: () => Date },
  headers: Headers,
): Promise<Principal | undefined> {
  const now = deps.now?.() ?? new Date();
  const authz = headers.get("authorization");
  if (authz) {
    const m = /^Bearer\s+(\S+)$/i.exec(authz.trim());
    if (!m?.[1]?.startsWith("trg_"))
      throw new ServiceError(401, "use Authorization: Bearer trg_live_…", "bad_token");
    const t = await authenticateToken(deps.db, m[1], now);
    if (!t) throw new ServiceError(401, "this token is invalid, expired or revoked", "bad_token");
    const ws = await workspaceById(deps.db, t.workspaceId);
    if (!ws) throw new ServiceError(401, "this token's workspace no longer exists", "bad_token");
    if (ws.expiresAt && new Date(ws.expiresAt) <= now)
      throw new ServiceError(401, "this demo workspace has expired", "bad_token");
    const role = t.createdBy ? await roleIn(deps.db, ws.organizationId, t.createdBy) : undefined;
    if (!role || !t.createdBy)
      throw new ServiceError(401, "this token's creator no longer has access to the workspace", "bad_token");
    return {
      kind: "token",
      token: { id: t.tokenId, name: t.name, scopes: t.scopes, ratePerMinute: t.ratePerMinute },
      createdBy: t.createdBy,
      workspace: context(ws),
      permissions: intersect(t.scopes, permissionsOf(role)),
    };
  }

  const session = await deps.auth.api.getSession({ headers });
  if (!session) return undefined;
  const u = session.user as typeof session.user & { isAnonymous?: boolean | null };
  const user = { id: u.id, name: u.name, email: u.email, anonymous: Boolean(u.isAnonymous) };
  const requested = headers.get(WORKSPACE_HEADER) ?? cookieValue(headers, WORKSPACE_COOKIE) ?? null;
  let m: Membership | undefined;
  try {
    m = await resolveWorkspace(
      deps.db,
      user.id,
      requested,
      (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null,
    );
  } catch (e) {
    // A stale workspace cookie (left from another account) falls back; an explicit header is refused.
    if (!(e instanceof ServiceError) || headers.get(WORKSPACE_HEADER)) throw e;
    m = await resolveWorkspace(deps.db, user.id, null, null);
  }
  if (!m || (m.expiresAt && new Date(m.expiresAt) <= now))
    return { kind: "user", user, permissions: new Set() };
  let persona: Persona | undefined;
  let role: RoleName | undefined = isRole(m.role) ? m.role : undefined;
  if (m.demo) {
    persona =
      personaById(headers.get(PERSONA_HEADER) ?? cookieValue(headers, PERSONA_COOKIE)) ?? DEFAULT_PERSONA;
    role = persona.role;
  }
  return {
    kind: "user",
    user,
    workspace: context(m),
    role,
    memberRole: m.role,
    persona,
    permissions: role ? permissionsOf(role) : new Set(),
  };
}

export function requirePermission(
  p: Principal | undefined,
  permission: Permission,
): asserts p is Principal & {
  workspace: WorkspaceContext;
} {
  if (!p) throw new ServiceError(401, "sign in, or send an API token", "unauthenticated");
  if (!p.workspace) throw new ServiceError(403, "create or join an organization first", "no_workspace");
  if (!p.permissions.has(permission)) {
    const who =
      p.kind === "token"
        ? `this token (scopes: ${p.token.scopes.join(", ") || "none"})`
        : p.persona
          ? `${p.persona.name} (${p.persona.title})`
          : `your role (${p.role ?? p.memberRole ?? "none"})`;
    throw new ServiceError(
      403,
      `${who} can't ${ACTIONS[permission] ?? permission}: that needs ${permission}`,
      "forbidden",
    );
  }
}

/** The actor recorded in reviews, usage and the audit log. */
export function actorOf(p: Principal): {
  actorType: "user" | "token" | "demo";
  actorId: string;
  actorName: string;
} {
  if (p.kind === "token") return { actorType: "token", actorId: p.token.id, actorName: p.token.name };
  if (p.workspace?.demo)
    return { actorType: "demo", actorId: p.user.id, actorName: p.persona?.name ?? "visitor" };
  return { actorType: "user", actorId: p.user.id, actorName: p.user.name };
}
