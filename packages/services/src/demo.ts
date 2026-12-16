/**
 * Per-visitor demo workspaces with a persona switcher (plan P6, B.1). A visitor gets an anonymous
 * account and a workspace of their own that lives 24 hours; the switcher lets them act as each person
 * of the hero story. Personas apply only inside a demo workspace.
 */
import { randomBytes } from "node:crypto";
import { type Db, schema } from "@triage/db";
import { and, eq, inArray, lt, notInArray, sql } from "drizzle-orm";
import type { RoleName } from "./access";
import type { Auth } from "./auth";
import { ServiceError } from "./errors";
import { membershipsOf } from "./workspaces";

export interface Persona {
  id: string;
  name: string;
  role: RoleName;
  title: string;
  does: string;
}

export const PERSONAS: readonly Persona[] = [
  {
    id: "priya",
    name: "Priya",
    role: "developer",
    title: "Developer",
    does: "reviews her transport and fixes it",
  },
  {
    id: "meera",
    name: "Meera",
    role: "release_manager",
    title: "Release manager",
    does: "builds the release and books the window",
  },
  { id: "arjun", name: "Arjun", role: "cab", title: "CAB approver", does: "approves with his passkey" },
  { id: "sara", name: "Sara", role: "qa", title: "QA", does: "attaches evidence for the affected tests" },
  {
    id: "daniel",
    name: "Daniel",
    role: "auditor",
    title: "Auditor",
    does: "verifies the audit chain and downloads evidence",
  },
  {
    id: "kiran",
    name: "Kiran",
    role: "admin",
    title: "Basis and admin",
    does: "sets policies and adds model keys",
  },
];

export const personaById = (id: string | undefined | null) => PERSONAS.find((p) => p.id === id);

/** The demo's first persona: the hero story starts with Priya's transport. */
export const DEFAULT_PERSONA = PERSONAS[0]!;

export interface Purged {
  workspaces: number;
  organizations: number;
  users: number;
}

/**
 * Deletes expired demo workspaces (their rows go with them through the foreign keys), organizations
 * left with no workspace, and anonymous users left with no membership. Daily from a Temporal schedule
 * (P8); until then hourly from the API.
 */
export async function purgeExpiredDemos(db: Db, now = new Date()): Promise<Purged> {
  return db.transaction(async (tx) => {
    const gone = await tx
      .delete(schema.workspaces)
      .where(and(eq(schema.workspaces.demo, true), lt(schema.workspaces.expiresAt, now)))
      .returning({ organizationId: schema.workspaces.organizationId });
    const orgIds = [...new Set(gone.map((g) => g.organizationId))];
    let organizations = 0;
    if (orgIds.length > 0) {
      const stillUsed = tx
        .select({ id: schema.workspaces.organizationId })
        .from(schema.workspaces)
        .where(inArray(schema.workspaces.organizationId, orgIds));
      organizations = (
        await tx
          .delete(schema.organizations)
          .where(
            and(inArray(schema.organizations.id, orgIds), notInArray(schema.organizations.id, stillUsed)),
          )
          .returning({ id: schema.organizations.id })
      ).length;
    }
    const users = (
      await tx
        .delete(schema.users)
        .where(
          and(
            eq(schema.users.isAnonymous, true),
            lt(schema.users.createdAt, new Date(now.getTime() - 3_600_000)),
            sql`NOT EXISTS (SELECT 1 FROM ${schema.members} WHERE ${schema.members.userId} = ${schema.users.id})`,
          ),
        )
        .returning({ id: schema.users.id })
    ).length;
    return { workspaces: gone.length, organizations, users };
  });
}

/**
 * Starts a visitor's demo: their anonymous session creates a demo organization (the auth hooks make
 * it a demo, with a workspace that expires in 24 hours). Calling it again returns the same one.
 */
export async function startDemo(
  deps: { db: Db; auth: Auth },
  headers: Headers,
): Promise<{ workspaceId: string; organizationId: string; expiresAt: string | null; created: boolean }> {
  const session = await deps.auth.api.getSession({ headers });
  if (!session)
    throw new ServiceError(401, "start a visitor session first (sign-in/anonymous)", "unauthenticated");
  const u = session.user as typeof session.user & { isAnonymous?: boolean | null };
  if (!u.isAnonymous)
    throw new ServiceError(409, "you're signed in: the demo is for visitors", "not_a_visitor");
  const existing = (await membershipsOf(deps.db, u.id)).find((m) => m.demo);
  if (existing)
    return {
      workspaceId: existing.workspaceId,
      organizationId: existing.organizationId,
      expiresAt: existing.expiresAt,
      created: false,
    };
  const org = await deps.auth.api.createOrganization({
    headers,
    body: { name: "TRiage demo", slug: `demo-${randomBytes(6).toString("hex")}` },
  });
  const m = (await membershipsOf(deps.db, u.id)).find((x) => x.organizationId === org?.id);
  if (!m) throw new Error("the demo organization was created without a workspace");
  return {
    workspaceId: m.workspaceId,
    organizationId: m.organizationId,
    expiresAt: m.expiresAt,
    created: true,
  };
}
