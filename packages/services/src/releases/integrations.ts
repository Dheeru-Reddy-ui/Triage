/**
 * The workspace's approval channels (plan P8): TRiage's Slack app in a channel the workspace picks,
 * a Teams incoming webhook, email addresses. And who is who in Slack, so a button press there acts
 * as that person, with their role, and nobody else.
 */
import { appendAudit, type Db, schema, withWorkspace } from "@triage/db";
import { and, eq } from "drizzle-orm";
import { ServiceError } from "../errors";
import { hasFeature } from "../plans";
import { roleIn, workspaceById } from "../workspaces";
import type { SlackAction } from "./messages";
import { TEAMS_HOST } from "./notify";
import { decide, type ReleaseContext } from "./service";

export interface IntegrationsView {
  slack: {
    enabled: boolean;
    teamId: string;
    channel: string;
    people: Array<{ slackUserId: string; userId: string; name: string | null }>;
  } | null;
  teams: { enabled: boolean; host: string | null } | null;
  email: { enabled: boolean; to: string[] } | null;
  /** What this server can send with: TRiage's Slack app and a mail server. */
  server: { slack: boolean; email: boolean };
}

export interface IntegrationsContext {
  db: Db;
  server: { slack: boolean; email: boolean };
  seal?: ((workspaceId: string, label: string, plain: string) => Promise<Buffer>) | undefined;
  open?: ((workspaceId: string, label: string, sealed: Buffer) => Promise<string>) | undefined;
}

interface Who {
  type: "user" | "token" | "demo";
  id: string;
  name: string;
}

export async function listIntegrations(
  c: IntegrationsContext,
  workspaceId: string,
): Promise<IntegrationsView> {
  const { rows, people } = await withWorkspace(c.db, workspaceId, async (tx) => ({
    rows: await tx.select().from(schema.integrations),
    people: await tx
      .select({
        slackUserId: schema.chatIdentities.externalUserId,
        userId: schema.chatIdentities.userId,
        teamId: schema.chatIdentities.teamId,
      })
      .from(schema.chatIdentities)
      .where(eq(schema.chatIdentities.provider, "slack")),
  }));
  const names = new Map<string, string>();
  for (const p of people) {
    const [u] = await c.db
      .select({ name: schema.users.name })
      .from(schema.users)
      .where(eq(schema.users.id, p.userId))
      .limit(1);
    if (u) names.set(p.userId, u.name);
  }
  const slack = rows.find((r) => r.kind === "slack");
  const teams = rows.find((r) => r.kind === "teams");
  const email = rows.find((r) => r.kind === "email");
  let host: string | null = null;
  if (teams?.sealed && c.open) {
    try {
      host = new URL(await c.open(workspaceId, "teams-webhook", Buffer.from(teams.sealed))).hostname;
    } catch {
      host = null;
    }
  }
  const sc = (slack?.config ?? {}) as { teamId?: string; channel?: string };
  return {
    slack: slack
      ? {
          enabled: slack.enabled,
          teamId: sc.teamId ?? "",
          channel: sc.channel ?? "",
          people: people
            .filter((p) => p.teamId === sc.teamId)
            .map((p) => ({
              slackUserId: p.slackUserId,
              userId: p.userId,
              name: names.get(p.userId) ?? null,
            })),
        }
      : null,
    teams: teams ? { enabled: teams.enabled, host } : null,
    email: email
      ? { enabled: email.enabled, to: ((email.config ?? {}) as { to?: string[] }).to ?? [] }
      : null,
    server: c.server,
  };
}

async function upsert(
  c: IntegrationsContext,
  workspaceId: string,
  who: Who,
  kind: "slack" | "teams" | "email",
  config: Record<string, unknown>,
  enabled: boolean,
  sealed?: Buffer,
) {
  await withWorkspace(c.db, workspaceId, async (tx) => {
    await tx
      .insert(schema.integrations)
      .values({ workspaceId, kind, config, enabled, ...(sealed ? { sealed } : {}) })
      .onConflictDoUpdate({
        target: [schema.integrations.workspaceId, schema.integrations.kind],
        set: { config, enabled, ...(sealed ? { sealed } : {}) },
      });
    await appendAudit(tx, workspaceId, {
      actorType: who.type,
      actorId: who.id,
      actorName: who.name,
      action: `integrations.${kind}_set`,
      subjectType: "integration",
      subjectId: kind,
      // Never the webhook URL: it is a secret.
      data: { enabled, ...(kind === "teams" ? {} : config) },
    });
  });
}

export async function setSlack(
  c: IntegrationsContext,
  workspaceId: string,
  who: Who,
  s: { teamId: string; channel: string; enabled?: boolean | undefined },
) {
  if (!/^T[A-Z0-9]{2,20}$/.test(s.teamId))
    throw new ServiceError(400, "the Slack workspace id looks like T0123ABCD", "bad_request");
  if (!/^[CG][A-Z0-9]{2,20}$/.test(s.channel))
    throw new ServiceError(400, "the Slack channel id looks like C0123ABCD", "bad_request");
  await upsert(c, workspaceId, who, "slack", { teamId: s.teamId, channel: s.channel }, s.enabled ?? true);
}

export async function setTeams(
  c: IntegrationsContext,
  workspaceId: string,
  who: Who,
  s: { webhookUrl?: string | undefined; enabled?: boolean | undefined },
) {
  let sealed: Buffer | undefined;
  if (s.webhookUrl !== undefined) {
    let url: URL;
    try {
      url = new URL(s.webhookUrl);
    } catch {
      throw new ServiceError(400, "that isn't a URL", "bad_request");
    }
    if (!TEAMS_HOST(url))
      throw new ServiceError(
        400,
        "use the HTTPS webhook URL Teams gave you (webhook.office.com or a Power Automate workflow)",
        "bad_request",
      );
    if (!c.seal) throw new Error("no key vault to seal the webhook URL with");
    sealed = await c.seal(workspaceId, "teams-webhook", url.toString());
  } else {
    const [have] = await withWorkspace(c.db, workspaceId, (tx) =>
      tx.select().from(schema.integrations).where(eq(schema.integrations.kind, "teams")),
    );
    if (!have?.sealed) throw new ServiceError(400, "add the webhook URL first", "bad_request");
  }
  await upsert(c, workspaceId, who, "teams", {}, s.enabled ?? true, sealed);
}

export async function setEmail(
  c: IntegrationsContext,
  workspaceId: string,
  who: Who,
  s: { to: string[]; enabled?: boolean | undefined },
) {
  const to = [...new Set(s.to.map((a) => a.trim().toLowerCase()))].filter(Boolean);
  if (to.length === 0 || to.length > 20) throw new ServiceError(400, "give 1 to 20 addresses", "bad_request");
  const bad = to.filter((a) => !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(a));
  if (bad.length) throw new ServiceError(400, `not an email address: ${bad.join(", ")}`, "bad_request");
  await upsert(c, workspaceId, who, "email", { to }, s.enabled ?? true);
}

export async function removeIntegration(
  c: IntegrationsContext,
  workspaceId: string,
  who: Who,
  kind: "slack" | "teams" | "email",
) {
  await withWorkspace(c.db, workspaceId, async (tx) => {
    const gone = await tx
      .delete(schema.integrations)
      .where(eq(schema.integrations.kind, kind))
      .returning({ id: schema.integrations.id });
    if (gone.length === 0) throw new ServiceError(404, `no ${kind} integration`, "not_found");
    if (kind === "slack")
      await tx.delete(schema.chatIdentities).where(eq(schema.chatIdentities.provider, "slack"));
    await appendAudit(tx, workspaceId, {
      actorType: who.type,
      actorId: who.id,
      actorName: who.name,
      action: `integrations.${kind}_removed`,
      subjectType: "integration",
      subjectId: kind,
    });
  });
}

/**
 * Says which TRiage member a Slack user is. An admin does it: without "Sign in with Slack" TRiage
 * can't check that a Slack id is someone's own, so people don't claim ids themselves.
 */
export async function linkSlackUser(
  c: IntegrationsContext,
  workspaceId: string,
  organizationId: string,
  who: Who,
  s: { slackUserId: string; userId: string },
) {
  if (!/^[UW][A-Z0-9]{2,20}$/.test(s.slackUserId))
    throw new ServiceError(400, "the Slack user id looks like U0123ABCD", "bad_request");
  if (!(await roleIn(c.db, organizationId, s.userId)))
    throw new ServiceError(404, "that person isn't a member of this organization", "not_found");
  await withWorkspace(c.db, workspaceId, async (tx) => {
    const [slack] = await tx.select().from(schema.integrations).where(eq(schema.integrations.kind, "slack"));
    const teamId = ((slack?.config ?? {}) as { teamId?: string }).teamId;
    if (!teamId) throw new ServiceError(409, "connect Slack first", "conflict");
    await tx
      .insert(schema.chatIdentities)
      .values({ workspaceId, provider: "slack", teamId, externalUserId: s.slackUserId, userId: s.userId })
      .onConflictDoUpdate({
        target: [
          schema.chatIdentities.workspaceId,
          schema.chatIdentities.provider,
          schema.chatIdentities.teamId,
          schema.chatIdentities.externalUserId,
        ],
        set: { userId: s.userId },
      });
    await appendAudit(tx, workspaceId, {
      actorType: who.type,
      actorId: who.id,
      actorName: who.name,
      action: "integrations.slack_user_linked",
      subjectType: "user",
      subjectId: s.userId,
      data: { slackUserId: s.slackUserId },
    });
  });
}

export async function unlinkSlackUser(
  c: IntegrationsContext,
  workspaceId: string,
  who: Who,
  slackUserId: string,
) {
  await withWorkspace(c.db, workspaceId, async (tx) => {
    const gone = await tx
      .delete(schema.chatIdentities)
      .where(
        and(
          eq(schema.chatIdentities.provider, "slack"),
          eq(schema.chatIdentities.externalUserId, slackUserId),
        ),
      )
      .returning({ id: schema.chatIdentities.id });
    if (gone.length === 0) throw new ServiceError(404, "that Slack user isn't linked", "not_found");
    await appendAudit(tx, workspaceId, {
      actorType: who.type,
      actorId: who.id,
      actorName: who.name,
      action: "integrations.slack_user_unlinked",
      subjectType: "user",
      data: { slackUserId },
    });
  });
}

/** What to tell the person in Slack after their press. */
export interface SlackReply {
  ok: boolean;
  text: string;
}

/**
 * A verified Slack button press (plan P8, done-when 2): the person it maps to decides, with their own
 * role, through the same checks as in the app, and the decision reaches the workflow as a signal.
 */
export async function slackDecision(c: ReleaseContext, a: SlackAction): Promise<SlackReply> {
  const ws = await workspaceById(c.db, a.value.w);
  if (!ws) return { ok: false, text: "That TRiage workspace no longer exists." };
  if (ws.demo) return { ok: false, text: "Demo workspaces don't take approvals from Slack." };
  if (!hasFeature(ws.plan, "slack"))
    return { ok: false, text: "Approvals from Slack come with TRiage's Team plan." };
  const { slack, identity } = await withWorkspace(c.db, ws.workspaceId, async (tx) => ({
    slack: (await tx.select().from(schema.integrations).where(eq(schema.integrations.kind, "slack")))[0],
    identity: (
      await tx
        .select()
        .from(schema.chatIdentities)
        .where(
          and(
            eq(schema.chatIdentities.provider, "slack"),
            eq(schema.chatIdentities.teamId, a.teamId),
            eq(schema.chatIdentities.externalUserId, a.userId),
          ),
        )
    )[0],
  }));
  const teamId = ((slack?.config ?? {}) as { teamId?: string }).teamId;
  if (!slack?.enabled || teamId !== a.teamId)
    return { ok: false, text: "This Slack workspace isn't connected to that TRiage workspace." };
  if (!identity)
    return {
      ok: false,
      text: "Your Slack account isn't linked to TRiage yet: ask an admin to link it under Settings → Integrations.",
    };
  const role = await roleIn(c.db, ws.organizationId, identity.userId);
  if (!role) return { ok: false, text: "You're no longer a member of this TRiage organization." };
  const [u] = await c.db
    .select({ name: schema.users.name })
    .from(schema.users)
    .where(eq(schema.users.id, identity.userId))
    .limit(1);
  const name = u?.name ?? a.userName;
  try {
    await decide(c, ws.workspaceId, { type: "user", id: identity.userId, name, role }, a.value.r, {
      stageId: a.value.s,
      decision: a.value.d,
      manifestHash: a.value.h,
      via: "slack",
    });
  } catch (e) {
    if (e instanceof ServiceError) return { ok: false, text: `Not recorded: ${e.message}.` };
    throw e;
  }
  return { ok: true, text: `${a.value.d === "approve" ? "Approved" : "Rejected"} by ${name}, from Slack.` };
}
