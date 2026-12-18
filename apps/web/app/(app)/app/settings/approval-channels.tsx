"use client";

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Select,
} from "@triage/ui";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { authClient, must } from "@/lib/auth-client";
import { api } from "@/lib/client-api";
import type { Workspace } from "@/lib/me";
import type { IntegrationsView } from "@/lib/types";

interface Member {
  userId: string;
  role: string;
  user: { name: string };
}

/**
 * Where approval requests go (plan P8): Slack buttons that signal the release workflow, a Teams card
 * with a signed link, email with the same link. Every request also appears in the app.
 */
export function ApprovalChannels({ view, ws }: { view: IntegrationsView; ws: Workspace }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [members, setMembers] = useState<Member[]>([]);
  const chat = ws.plan !== "free" && !ws.demo;
  useEffect(() => {
    if (!chat) return;
    void must(authClient.organization.getFullOrganization())
      .then((o) => setMembers(((o as unknown as { members: Member[] }).members ?? []).slice(0, 200)))
      .catch(() => {});
  }, [chat]);

  const run = async (fn: () => Promise<unknown>, form?: HTMLFormElement) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      form?.reset();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  };
  const put = (kind: string, body: unknown) => api(`/integrations/${kind}`, { method: "PUT", body });
  const field = (e: FormEvent<HTMLFormElement>, k: string) =>
    String(new FormData(e.currentTarget).get(k) ?? "").trim();

  return (
    <Card id="approval-channels">
      <CardHeader>
        <CardTitle as="h2">Approval requests</CardTitle>
        <CardDescription>
          Every request appears in the app. Here, also send them to Slack, Teams or email. A link in a request
          only finds the release: deciding still needs a signed-in member with the right role.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6 text-sm">
        <section aria-labelledby="slack-title" className="flex flex-col gap-2">
          <h3 id="slack-title" className="flex items-center gap-2 font-semibold">
            Slack {view.slack?.enabled ? <Badge tone="pass">On</Badge> : null}
            {ws.plan === "free" ? <Badge tone="outline">Team plan</Badge> : null}
          </h3>
          {!view.server.slack ? (
            <p className="text-xs text-ink-muted">
              This server has no Slack app (SLACK_BOT_TOKEN), so nothing is posted yet.
            </p>
          ) : null}
          {chat ? (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  void run(
                    () =>
                      put("slack", { teamId: field(e, "team"), channel: field(e, "channel"), enabled: true }),
                    form,
                  );
                }}
                className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
              >
                <Field label="Slack workspace id">
                  {(p) => (
                    <Input
                      {...p}
                      name="team"
                      placeholder="T0123ABCD"
                      defaultValue={view.slack?.teamId}
                      required
                    />
                  )}
                </Field>
                <Field label="Channel id">
                  {(p) => (
                    <Input
                      {...p}
                      name="channel"
                      placeholder="C0123ABCD"
                      defaultValue={view.slack?.channel}
                      required
                    />
                  )}
                </Field>
                <Button size="sm" type="submit" disabled={busy}>
                  Save
                </Button>
              </form>
              {view.slack ? (
                <div className="flex flex-col gap-2">
                  <p className="text-xs text-ink-muted">
                    A button press counts as the TRiage member its Slack user is linked to, with that member's
                    role.
                  </p>
                  <ul className="flex flex-col divide-y divide-border">
                    {view.slack.people.map((p) => (
                      <li key={p.slackUserId} className="flex items-center gap-3 py-1.5">
                        <span className="font-mono text-xs">{p.slackUserId}</span>
                        <span className="flex-1">{p.name ?? p.userId}</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            void run(() =>
                              api(`/integrations/slack/people/${p.slackUserId}`, { method: "DELETE" }),
                            )
                          }
                        >
                          Unlink
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const slackUser = field(e, "slackUser");
                      void run(
                        () =>
                          api(`/integrations/slack/people/${encodeURIComponent(slackUser)}`, {
                            method: "PUT",
                            body: { userId: field(e, "member") },
                          }),
                        form,
                      );
                    }}
                    className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
                  >
                    <Field label="Slack user id">
                      {(p) => <Input {...p} name="slackUser" placeholder="U0123ABCD" required />}
                    </Field>
                    <Field label="Member">
                      {(p) => (
                        <Select {...p} name="member" required>
                          {members.map((m) => (
                            <option key={m.userId} value={m.userId}>
                              {m.user.name} ({m.role.replace("_", " ")})
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                    <Button
                      size="sm"
                      type="submit"
                      variant="secondary"
                      disabled={busy || members.length === 0}
                    >
                      Link
                    </Button>
                  </form>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="self-start"
                    disabled={busy}
                    onClick={() => void run(() => api("/integrations/slack", { method: "DELETE" }))}
                  >
                    Disconnect Slack
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-ink-muted">
              {ws.demo ? "Demo workspaces don't connect Slack." : "Slack approvals come with the Team plan."}
            </p>
          )}
        </section>

        <section aria-labelledby="teams-title" className="flex flex-col gap-2">
          <h3 id="teams-title" className="flex items-center gap-2 font-semibold">
            Microsoft Teams {view.teams?.enabled ? <Badge tone="pass">On</Badge> : null}
            {ws.plan === "free" ? <Badge tone="outline">Team plan</Badge> : null}
          </h3>
          {chat ? (
            <>
              {view.teams?.host ? (
                <p className="text-xs text-ink-muted">
                  Posting to a webhook on {view.teams.host}. The address is stored encrypted and never shown
                  again.
                </p>
              ) : null}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  void run(() => put("teams", { webhookUrl: field(e, "url"), enabled: true }), form);
                }}
                className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
              >
                <Field
                  label={view.teams ? "Replace the incoming webhook address" : "Incoming webhook address"}
                >
                  {(p) => (
                    <Input
                      {...p}
                      name="url"
                      type="url"
                      autoComplete="off"
                      placeholder="https://….webhook.office.com/…"
                      required
                    />
                  )}
                </Field>
                <Button size="sm" type="submit" disabled={busy}>
                  Save
                </Button>
              </form>
              {view.teams ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="self-start"
                  disabled={busy}
                  onClick={() => void run(() => api("/integrations/teams", { method: "DELETE" }))}
                >
                  Disconnect Teams
                </Button>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-ink-muted">
              {ws.demo ? "Demo workspaces don't connect Teams." : "Teams approvals come with the Team plan."}
            </p>
          )}
        </section>

        <section aria-labelledby="email-title" className="flex flex-col gap-2">
          <h3 id="email-title" className="flex items-center gap-2 font-semibold">
            Email {view.email?.enabled ? <Badge tone="pass">On</Badge> : null}
          </h3>
          {!view.server.email ? (
            <p className="text-xs text-ink-muted">
              This server has no mail server (SMTP_URL), so nothing is sent yet.
            </p>
          ) : null}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const to = field(e, "to")
                .split(/[\s,;]+/)
                .filter(Boolean);
              void run(() => put("email", { to, enabled: true }));
            }}
            className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
          >
            <Field label="Addresses" hint="Comma-separated, up to 20">
              {(p) => (
                <Input
                  {...p}
                  name="to"
                  defaultValue={view.email?.to.join(", ")}
                  placeholder="cab@example.com"
                  required
                />
              )}
            </Field>
            <Button size="sm" type="submit" disabled={busy}>
              Save
            </Button>
          </form>
          {view.email ? (
            <Button
              size="sm"
              variant="ghost"
              className="self-start"
              disabled={busy}
              onClick={() => void run(() => api("/integrations/email", { method: "DELETE" }))}
            >
              Stop email
            </Button>
          ) : null}
        </section>
        <FormError message={error} />
      </CardContent>
    </Card>
  );
}
