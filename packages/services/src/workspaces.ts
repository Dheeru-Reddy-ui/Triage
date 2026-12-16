/**
 * Workspaces and who may use them. Membership is per organization; every member of an organization can
 * open its workspaces, with the permissions of their role there.
 */
import { randomBytes } from "node:crypto";
import { DATA_MODES, type DataMode } from "@triage/ai";
import { type Db, schema } from "@triage/db";
import { and, asc, eq } from "drizzle-orm";
import { ServiceError } from "./errors";
import { isPlan, type Plan } from "./plans";

export interface Membership {
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  demo: boolean;
  expiresAt: string | null;
  dataMode: DataMode;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  role: string;
  plan: Plan;
}

export async function membershipsOf(db: Db, userId: string): Promise<Membership[]> {
  const rows = await db
    .select({
      workspaceId: schema.workspaces.id,
      workspaceName: schema.workspaces.name,
      workspaceSlug: schema.workspaces.slug,
      demo: schema.workspaces.demo,
      expiresAt: schema.workspaces.expiresAt,
      dataMode: schema.workspaces.dataMode,
      organizationId: schema.organizations.id,
      organizationName: schema.organizations.name,
      organizationSlug: schema.organizations.slug,
      role: schema.members.role,
      plan: schema.orgPlans.plan,
    })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.members.organizationId))
    .innerJoin(schema.workspaces, eq(schema.workspaces.organizationId, schema.organizations.id))
    .leftJoin(schema.orgPlans, eq(schema.orgPlans.organizationId, schema.organizations.id))
    .where(eq(schema.members.userId, userId))
    .orderBy(asc(schema.organizations.createdAt), asc(schema.workspaces.createdAt));
  return rows.map((r) => ({
    ...r,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    dataMode: isDataMode(r.dataMode) ? r.dataMode : "trusted",
    plan: r.plan && isPlan(r.plan) ? r.plan : "free",
  }));
}

/**
 * The workspace a signed-in request acts in: the one it names, if the user is a member, else the first
 * of the active organization, else the user's first. Naming a workspace the user isn't a member of is
 * refused, never silently replaced.
 */
export async function resolveWorkspace(
  db: Db,
  userId: string,
  requested?: string | null,
  activeOrganizationId?: string | null,
): Promise<Membership | undefined> {
  const all = await membershipsOf(db, userId);
  if (requested) {
    const m = all.find((x) => x.workspaceId === requested);
    if (!m) throw new ServiceError(403, "you aren't a member of that workspace", "not_a_member");
    return m;
  }
  return all.find((x) => x.organizationId === activeOrganizationId) ?? all[0];
}

export const isDataMode = (m: string): m is DataMode => (DATA_MODES as readonly string[]).includes(m);

export const slugify = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "workspace";

export async function createWorkspace(
  db: Db,
  input: {
    organizationId: string;
    name: string;
    demo?: boolean;
    expiresAt?: Date | null;
    dataMode?: DataMode;
  },
): Promise<typeof schema.workspaces.$inferSelect> {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 60)
    throw new ServiceError(400, "a workspace name has 1 to 60 characters");
  let slug = slugify(name);
  const taken = await db
    .select({ slug: schema.workspaces.slug })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.organizationId, input.organizationId));
  if (taken.some((t) => t.slug === slug)) slug = `${slug}-${randomBytes(2).toString("hex")}`;
  const [w] = await db
    .insert(schema.workspaces)
    .values({
      organizationId: input.organizationId,
      name,
      slug,
      demo: input.demo ?? false,
      expiresAt: input.expiresAt ?? null,
      // The seeded demo is open-source code (D.7 public); everyone else's starts trusted.
      dataMode: input.dataMode ?? (input.demo ? "public" : "trusted"),
    })
    .returning();
  return w!;
}

export async function planOf(db: Db, organizationId: string): Promise<Plan> {
  const [p] = await db
    .select()
    .from(schema.orgPlans)
    .where(eq(schema.orgPlans.organizationId, organizationId));
  return p && isPlan(p.plan) ? p.plan : "free";
}

export async function setPlan(db: Db, organizationId: string, plan: Plan): Promise<void> {
  await db
    .insert(schema.orgPlans)
    .values({ organizationId, plan })
    .onConflictDoUpdate({ target: schema.orgPlans.organizationId, set: { plan, updatedAt: new Date() } });
}

/** Seats in use: members plus pending invitations (B.4 counts both). */
export async function seatsUsed(db: Db, organizationId: string): Promise<number> {
  const members = await db
    .select({ id: schema.members.id })
    .from(schema.members)
    .where(eq(schema.members.organizationId, organizationId));
  const pending = await db
    .select({ id: schema.invitations.id })
    .from(schema.invitations)
    .where(
      and(eq(schema.invitations.organizationId, organizationId), eq(schema.invitations.status, "pending")),
    );
  return members.length + pending.length;
}

/** A workspace by id, outside any membership check: for token principals and background jobs. */
export async function workspaceById(db: Db, id: string): Promise<Omit<Membership, "role"> | undefined> {
  const [r] = await db
    .select({
      workspaceId: schema.workspaces.id,
      workspaceName: schema.workspaces.name,
      workspaceSlug: schema.workspaces.slug,
      demo: schema.workspaces.demo,
      expiresAt: schema.workspaces.expiresAt,
      dataMode: schema.workspaces.dataMode,
      organizationId: schema.organizations.id,
      organizationName: schema.organizations.name,
      organizationSlug: schema.organizations.slug,
      plan: schema.orgPlans.plan,
    })
    .from(schema.workspaces)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.workspaces.organizationId))
    .leftJoin(schema.orgPlans, eq(schema.orgPlans.organizationId, schema.organizations.id))
    .where(eq(schema.workspaces.id, id));
  if (!r) return undefined;
  return {
    ...r,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    dataMode: isDataMode(r.dataMode) ? r.dataMode : "trusted",
    plan: r.plan && isPlan(r.plan) ? r.plan : "free",
  };
}

/** A user's role in an organization, or undefined when they aren't a member. */
export async function roleIn(db: Db, organizationId: string, userId: string): Promise<string | undefined> {
  const [m] = await db
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(and(eq(schema.members.organizationId, organizationId), eq(schema.members.userId, userId)));
  return m?.role;
}

export async function setDataMode(db: Db, workspaceId: string, mode: DataMode): Promise<void> {
  await db.update(schema.workspaces).set({ dataMode: mode }).where(eq(schema.workspaces.id, workspaceId));
}
