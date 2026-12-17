"use client";

import { Card, CardContent, CardHeader, CardTitle, QuotaMeter, Select } from "@triage/ui";
import { useRouter } from "next/navigation";
import { Fragment, useId, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { api } from "@/lib/client-api";
import type { Workspace } from "@/lib/me";

const MODES = {
  public: "Public: any free provider (open-source code only)",
  trusted: "Trusted: only providers whose terms rule out training on your code",
  local: "Local only: code never leaves this server (Ollama)",
};

export interface Usage {
  sharedAi: { limit: number; used: number; remaining: number; resetsAt: string };
  ownKeys: Array<{ provider: string; last4: string }>;
  /** Each own key's quota as the provider last reported it (D.9). */
  providerQuota: Array<{
    provider: string;
    minute: { used: number; limit?: number };
    day: { used: number; limit?: number };
    blockedUntil?: string;
    remainingReported?: number;
  }>;
}

/** "00:00 UTC": the same text on the server and in the browser, so hydration agrees. */
const utcTime = (iso: string) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;

export function WorkspaceSection({
  ws,
  usage,
  admin,
  role,
}: {
  ws: Workspace;
  usage?: Usage;
  admin: boolean;
  role?: string;
}) {
  const router = useRouter();
  const id = useId();
  const [error, setError] = useState<string>();
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Workspace</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1">
          <dt className="text-ink-subtle">Organization</dt>
          <dd>{ws.organizationName}</dd>
          <dt className="text-ink-subtle">Workspace</dt>
          <dd>{ws.name}</dd>
          <dt className="text-ink-subtle">Plan</dt>
          <dd className="capitalize">{ws.plan}</dd>
          <dt className="text-ink-subtle">Your role</dt>
          <dd>{role?.replace("_", " ") ?? "none"}</dd>
        </dl>
        {usage ? (
          <div className="flex flex-col gap-4">
            {usage.ownKeys.length > 0 ? (
              <p>
                AI reviews run on your own {usage.ownKeys.map((k) => k.provider).join(" and ")} key, so the
                shared daily quota doesn't apply.
              </p>
            ) : (
              <QuotaMeter
                label="AI reviews today, shared key"
                used={usage.sharedAi.used}
                limit={usage.sharedAi.limit}
                note={`Resets at ${utcTime(usage.sharedAi.resetsAt)}. Past the limit, the rules still decide and the AI waits.`}
              />
            )}
            {usage.providerQuota.map((q) => (
              <Fragment key={q.provider}>
                <QuotaMeter
                  label={`Your ${q.provider} key, today`}
                  used={q.day.used}
                  limit={q.day.limit}
                  note={
                    q.blockedUntil
                      ? `Resting after a rate limit until ${utcTime(q.blockedUntil)}.`
                      : `${q.minute.used}${q.minute.limit ? ` of ${q.minute.limit}` : ""} this minute${q.remainingReported !== undefined ? `; the provider reports ${q.remainingReported} left` : ""}.`
                  }
                />
              </Fragment>
            ))}
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="font-medium">
            Where code may go
          </label>
          <Select
            id={id}
            value={ws.dataMode}
            disabled={!admin || ws.demo}
            onChange={async (e) => {
              setError(undefined);
              try {
                await api("/workspace", { method: "PATCH", body: { dataMode: e.target.value } });
                router.refresh();
              } catch (err) {
                setError(err instanceof Error ? err.message : "Couldn't change the mode.");
              }
            }}
          >
            {Object.entries(MODES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <p className="text-xs text-ink-subtle">
            The model router checks this before every call, and the audit log records which provider saw which
            change.
            {ws.demo
              ? " The demo reviews open-source code, so it stays public."
              : admin
                ? ""
                : " Only an admin can change it."}
          </p>
          <FormError message={error} />
        </div>
      </CardContent>
    </Card>
  );
}
