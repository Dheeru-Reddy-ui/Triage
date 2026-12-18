/**
 * What approvers receive (plan P8): a Slack message whose buttons signal the workflow, a Teams
 * Adaptive Card with a signed link, an email with the same link. Text only names the release, the
 * stage and counts: no code leaves TRiage this way.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface ApprovalAsk {
  workspaceId: string;
  releaseId: string;
  releaseName: string;
  urgent: boolean;
  stageId: string;
  stageTitle: string;
  role: string;
  dueAt: number;
  manifestHash: string;
  /** "3 transports, 1 CPI package". */
  summary: string;
  /** The screen to open the release on. */
  releaseUrl: string;
  /** The signed link to the approve screen. */
  approveUrl: string;
  /** Escalation or delegation: who is asked and why. */
  note?: string | undefined;
}

/** The value a Slack button carries back: which decision, on what. Slack signs the request it comes in. */
export interface SlackActionValue {
  w: string;
  r: string;
  s: string;
  d: "approve" | "reject";
  h: string;
}

export function slackMessage(a: ApprovalAsk, channel: string): Record<string, unknown> {
  const value = (d: "approve" | "reject") =>
    JSON.stringify({
      w: a.workspaceId,
      r: a.releaseId,
      s: a.stageId,
      d,
      h: a.manifestHash,
    } satisfies SlackActionValue);
  const due = Math.floor(a.dueAt / 1000);
  return {
    channel,
    text: `${a.releaseName}: ${a.stageTitle} needed`,
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `${a.urgent ? "Urgent fix" : "Release"}: ${a.releaseName}`.slice(0, 150),
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${a.stageTitle}* is waiting for the ${a.role.replace("_", " ")} role.${a.note ? `\n${a.note}` : ""}`,
        },
        fields: [
          { type: "mrkdwn", text: `*Ships*\n${a.summary}` },
          {
            type: "mrkdwn",
            text: `*Due*\n<!date^${due}^{date_short_pretty} {time}|${new Date(a.dueAt).toISOString()}>`,
          },
          { type: "mrkdwn", text: `*Manifest*\n\`${a.manifestHash.slice(0, 12)}\`` },
        ],
      },
      {
        type: "actions",
        block_id: "triage_approval",
        elements: [
          {
            type: "button",
            action_id: "triage_approve",
            style: "primary",
            text: { type: "plain_text", text: "Approve" },
            value: value("approve"),
          },
          {
            type: "button",
            action_id: "triage_reject",
            style: "danger",
            text: { type: "plain_text", text: "Reject" },
            value: value("reject"),
            confirm: {
              title: { type: "plain_text", text: "Reject this release?" },
              text: { type: "mrkdwn", text: "The release stops; it can be planned again." },
              confirm: { type: "plain_text", text: "Reject" },
              deny: { type: "plain_text", text: "Back" },
            },
          },
          {
            type: "button",
            action_id: "triage_open",
            text: { type: "plain_text", text: "Open in TRiage" },
            url: a.releaseUrl,
          },
        ],
      },
    ],
  };
}

export function teamsCard(a: ApprovalAsk): Record<string, unknown> {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.5",
          body: [
            {
              type: "TextBlock",
              size: "Medium",
              weight: "Bolder",
              wrap: true,
              text: `${a.urgent ? "Urgent fix" : "Release"}: ${a.releaseName}`,
            },
            {
              type: "TextBlock",
              wrap: true,
              text: `${a.stageTitle} is waiting for the ${a.role.replace("_", " ")} role.${a.note ? ` ${a.note}` : ""}`,
            },
            {
              type: "FactSet",
              facts: [
                { title: "Ships", value: a.summary },
                {
                  title: "Due",
                  value: new Date(a.dueAt).toISOString().replace("T", " ").slice(0, 16) + " UTC",
                },
                { title: "Manifest", value: a.manifestHash.slice(0, 12) },
              ],
            },
          ],
          actions: [{ type: "Action.OpenUrl", title: "Review and approve", url: a.approveUrl }],
        },
      },
    ],
  };
}

export function approvalEmail(a: ApprovalAsk): { subject: string; text: string; html: string } {
  const subject = `${a.urgent ? "[Urgent] " : ""}${a.releaseName}: ${a.stageTitle} needed`;
  const due = new Date(a.dueAt).toISOString().replace("T", " ").slice(0, 16);
  const text = [
    `${a.stageTitle} is waiting for the ${a.role.replace("_", " ")} role.`,
    a.note ?? "",
    `Ships: ${a.summary}`,
    `Due: ${due} UTC`,
    `Manifest: ${a.manifestHash.slice(0, 12)}`,
    "",
    `Review and approve: ${a.approveUrl}`,
  ]
    .filter((l, i) => l !== "" || i === 5)
    .join("\n");
  const esc = (s: string) =>
    s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
  const html = `<p>${esc(a.stageTitle)} is waiting for the ${esc(a.role.replace("_", " "))} role.${a.note ? ` ${esc(a.note)}` : ""}</p>
<table><tr><td>Ships</td><td>${esc(a.summary)}</td></tr><tr><td>Due</td><td>${esc(due)} UTC</td></tr><tr><td>Manifest</td><td><code>${esc(a.manifestHash.slice(0, 12))}</code></td></tr></table>
<p><a href="${esc(a.approveUrl)}">Review and approve</a></p>`;
  return { subject, text, html };
}

/**
 * Slack's request signature: `v0=` HMAC-SHA256 of `v0:<timestamp>:<body>` under the app's signing
 * secret. Requests more than five minutes old are refused, so a captured one can't be replayed later.
 */
export function verifySlack(
  secret: string,
  timestamp: string | null | undefined,
  signature: string | null | undefined,
  body: string,
  now: number,
): boolean {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const want = Buffer.from(
    `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`,
  );
  const got = Buffer.from(signature);
  return got.length === want.length && timingSafeEqual(got, want);
}

export interface SlackAction {
  teamId: string;
  userId: string;
  userName: string;
  value: SlackActionValue;
  responseUrl?: string | undefined;
}

/** The approve or reject press in a Slack interaction payload, if that's what it is. */
export function slackAction(body: string): SlackAction | undefined {
  const raw = new URLSearchParams(body).get("payload");
  if (!raw) return undefined;
  let p: {
    type?: string;
    team?: { id?: string };
    user?: { id?: string; username?: string; name?: string };
    actions?: Array<{ action_id?: string; value?: string }>;
    response_url?: string;
  };
  try {
    p = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (p.type !== "block_actions") return undefined;
  const act = p.actions?.find((a) => a.action_id === "triage_approve" || a.action_id === "triage_reject");
  if (!act?.value || !p.team?.id || !p.user?.id) return undefined;
  let v: SlackActionValue;
  try {
    v = JSON.parse(act.value) as SlackActionValue;
  } catch {
    return undefined;
  }
  if (
    typeof v.w !== "string" ||
    typeof v.r !== "string" ||
    typeof v.s !== "string" ||
    typeof v.h !== "string"
  )
    return undefined;
  if (v.d !== "approve" && v.d !== "reject") return undefined;
  // The button pressed decides, whatever the value says.
  v.d = act.action_id === "triage_reject" ? "reject" : "approve";
  return {
    teamId: p.team.id,
    userId: p.user.id,
    userName: p.user.name ?? p.user.username ?? p.user.id,
    value: v,
    responseUrl: p.response_url,
  };
}
