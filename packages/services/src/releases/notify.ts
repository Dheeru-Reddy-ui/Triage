/**
 * Telling people a release needs them (plan P8). Always in the app (the approvals inbox); besides,
 * through the workspace's integrations: TRiage's Slack app posts to the channel the workspace picked,
 * a Teams card goes to the workspace's incoming webhook, an email to its addresses. Each attempt is
 * recorded, sent or not and why, so the release shows who was asked when.
 */
import { type Db, schema, withWorkspace } from "@triage/db";
import { eq } from "drizzle-orm";
import { type ApprovalAsk, approvalEmail, slackMessage, teamsCard } from "./messages";

export interface Delivery {
  /** TRiage's Slack app (SLACK_BOT_TOKEN). */
  slackToken?: string | undefined;
  slackApi?: string | undefined;
  /** Sends an email (Nodemailer over SMTP_URL). */
  mail?: ((m: { to: string[]; subject: string; text: string; html: string }) => Promise<void>) | undefined;
  /** Opens a sealed integration secret: the Teams webhook URL. */
  openSecret?: ((workspaceId: string, label: string, sealed: Buffer) => Promise<string>) | undefined;
  /** Which hosts a Teams webhook may point at (SSRF guard). */
  teamsHost?: ((url: URL) => boolean) | undefined;
  fetch?: typeof fetch | undefined;
}

/** Teams incoming webhooks (Workflows or the older connector) live on Microsoft's hosts, over HTTPS. */
export const TEAMS_HOST = (u: URL) =>
  u.protocol === "https:" &&
  /(^|\.)(webhook\.office\.com|logic\.azure\.com|environment\.api\.powerplatform\.com)$/.test(u.hostname);

type Status = "sent" | "skipped" | "failed";
interface Attempt {
  channel: "inapp" | "slack" | "teams" | "email";
  recipient: string;
  status: Status;
  error?: string | undefined;
  payload: unknown;
}

async function post(
  f: typeof fetch,
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return f(url, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
}

/**
 * Sends `ask` to `recipient` (a role, `role:cab`, or a person, `user:<id>`) on every channel the
 * workspace set up, and records each attempt.
 */
export async function notify(
  db: Db,
  d: Delivery,
  ask: ApprovalAsk,
  recipient: string,
  subject: string,
): Promise<Attempt[]> {
  const f = d.fetch ?? fetch;
  const integrations = await withWorkspace(db, ask.workspaceId, (tx) =>
    tx.select().from(schema.integrations).where(eq(schema.integrations.workspaceId, ask.workspaceId)),
  );
  const attempts: Attempt[] = [{ channel: "inapp", recipient, status: "sent", payload: ask }];
  for (const i of integrations) {
    if (!i.enabled) continue;
    const config = (i.config ?? {}) as { channel?: string; to?: string[] };
    if (i.kind === "slack") {
      const channel = config.channel ?? "";
      const message = slackMessage(ask, channel);
      if (!d.slackToken) {
        attempts.push({
          channel: "slack",
          recipient: channel,
          status: "skipped",
          error: "TRiage's Slack app isn't set up on this server (SLACK_BOT_TOKEN)",
          payload: message,
        });
        continue;
      }
      try {
        const r = await post(f, `${d.slackApi ?? "https://slack.com/api"}/chat.postMessage`, message, {
          authorization: `Bearer ${d.slackToken}`,
        });
        const body = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        attempts.push({
          channel: "slack",
          recipient: channel,
          status: r.ok && body.ok ? "sent" : "failed",
          error: body.ok ? undefined : (body.error ?? `HTTP ${r.status}`),
          payload: message,
        });
      } catch (e) {
        attempts.push({
          channel: "slack",
          recipient: channel,
          status: "failed",
          error: (e as Error).message,
          payload: message,
        });
      }
    } else if (i.kind === "teams") {
      const card = teamsCard(ask);
      try {
        if (!i.sealed || !d.openSecret) throw new Error("no webhook URL is stored");
        const url = new URL(await d.openSecret(ask.workspaceId, "teams-webhook", Buffer.from(i.sealed)));
        if (!(d.teamsHost ?? TEAMS_HOST)(url))
          throw new Error(`webhooks may only go to Microsoft's Teams hosts, not ${url.hostname}`);
        const r = await post(f, url.toString(), card);
        attempts.push({
          channel: "teams",
          recipient: url.hostname,
          status: r.ok ? "sent" : "failed",
          error: r.ok ? undefined : `HTTP ${r.status}`,
          payload: card,
        });
      } catch (e) {
        attempts.push({
          channel: "teams",
          recipient: "webhook",
          status: "failed",
          error: (e as Error).message,
          payload: card,
        });
      }
    } else if (i.kind === "email") {
      const to = (config.to ?? []).filter((a) => /^[^\s@]+@[^\s@]+$/.test(a));
      const mail = approvalEmail(ask);
      if (!d.mail || to.length === 0) {
        attempts.push({
          channel: "email",
          recipient: to.join(", ") || "nobody",
          status: "skipped",
          error: d.mail ? "no addresses" : "no mail server on this server (SMTP_URL)",
          payload: { subject: mail.subject },
        });
        continue;
      }
      try {
        await d.mail({ to, ...mail });
        attempts.push({
          channel: "email",
          recipient: to.join(", "),
          status: "sent",
          payload: { subject: mail.subject },
        });
      } catch (e) {
        attempts.push({
          channel: "email",
          recipient: to.join(", "),
          status: "failed",
          error: (e as Error).message,
          payload: { subject: mail.subject },
        });
      }
    }
  }
  await withWorkspace(db, ask.workspaceId, (tx) =>
    tx.insert(schema.notifications).values(
      attempts.map((a) => ({
        workspaceId: ask.workspaceId,
        releaseId: ask.releaseId,
        channel: a.channel,
        recipient: a.recipient,
        subject,
        payload: a.payload as Record<string, unknown>,
        status: a.status,
        error: a.error ?? null,
        sentAt: a.status === "sent" ? new Date() : null,
      })),
    ),
  );
  return attempts;
}
