"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Panel } from "@triage/ui";
import { useState } from "react";
import { api } from "@/lib/client-api";
import { LocalTime } from "./local-time";

type Metrics = {
  changes: number;
  deployments: number;
  perWeek: number;
  medianHours: number | null;
  failureRate: number | null;
  restoreHours: number | null;
  failed: number;
  recovered: number;
};
type Day = { date: string; changes: number; failed: number };
type Report = {
  total: Metrics;
  rows: (Metrics & { system: string; team: string | null })[];
  calendar: Record<string, Day[]>;
  digest: { enabled: boolean; reason: string | null; canVerify: boolean };
};
type Scan = {
  at: string;
  comparisons: {
    axis: string;
    left: string;
    right: string;
    total: number;
    changed: number;
    onlyLeft: number;
    onlyRight: number;
    customizing: number;
    examples: string[];
  }[];
};
const hours = (n: number | null) => (n === null ? "—" : n + " h");
const percent = (n: number | null) => (n === null ? "—" : Number((n * 100).toFixed(1)) + "%");

function Calendar({ days, system }: { days: Day[]; system: string }) {
  const [selected, setSelected] = useState<string>();
  const day = days.find((d) => d.date === selected) ?? days.findLast((d) => d.changes > 0) ?? days.at(-1);
  const offset = days[0] ? (new Date(days[0].date).getUTCDay() + 6) % 7 : 0;
  return (
    <Panel id="change-calendar" title={"Change calendar · " + system}>
      <p className="mb-3 text-xs text-ink-muted">
        UTC · Columns start on Monday. Darker cells indicate more changes. A dot marks a failed change.
      </p>
      <div className="flex gap-2 overflow-x-auto py-1 text-xs">
        <div className="grid grid-rows-7 gap-1 text-ink-muted">
          {["Mon", "", "Wed", "", "Fri", "", "Sun"].map((s, i) => (
            <span key={s || String(i)} className="h-6 leading-6">
              {s}
            </span>
          ))}
        </div>
        <div className="grid grid-flow-col grid-rows-7 gap-1">
          {days.map((d, i) => {
            const label = d.date + " · " + d.changes + " changes · " + d.failed + " failed";
            return (
              <button
                type="button"
                key={d.date}
                title={label}
                aria-label={label}
                aria-pressed={day?.date === d.date}
                onClick={() => setSelected(d.date)}
                style={i === 0 ? { gridRowStart: offset + 1 } : undefined}
                className={
                  "size-6 rounded-sm border border-border aria-pressed:ring-2 aria-pressed:ring-ink " +
                  (d.changes === 0
                    ? "bg-surface-muted"
                    : d.changes < 3
                      ? "bg-accent-soft"
                      : d.changes < 10
                        ? "bg-accent-text/50"
                        : "bg-accent-text")
                }
              >
                {d.failed ? (
                  <span
                    aria-hidden="true"
                    className="inline-block size-2 rounded-full bg-ink ring-1 ring-surface"
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
      <p className="mt-3 text-sm tabular-nums" aria-live="polite">
        {day?.date} · {day?.changes} changes · {day?.failed} failed
      </p>
    </Panel>
  );
}

export function Executive({ days, target }: { days: number; target: string }) {
  const qc = useQueryClient();
  const verify = useMutation({
    mutationFn: async () => {
      const { authClient, must } = await import("@/lib/auth-client");
      const session = await must(authClient.getSession());
      if (!session?.user.email) throw new Error("Sign in again to verify your email.");
      await must(
        authClient.sendVerificationEmail({ email: session.user.email, callbackURL: "/app#weekly-digest" }),
      );
    },
  });
  const q = useQuery({
    queryKey: ["analytics", days],
    queryFn: () => api<Report>("/analytics?days=" + days),
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api("/analytics/digest", { method: "PUT", body: { enabled } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["analytics"] }),
  });
  if (!q.data)
    return q.isError ? (
      <Button onClick={() => void q.refetch()}>Retry executive report</Button>
    ) : (
      <p role="status">Loading executive report…</p>
    );
  const { total: t, rows, calendar, digest } = q.data;
  return (
    <>
      <Panel id="executive" title="Executive overview">
        <p className="mb-4 text-sm text-ink-muted">
          All systems · Last {days} days · {t.changes} changes in {t.deployments} deployments ·{" "}
          {t.failed - t.recovered} failures without recorded recovery
        </p>
        <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {[
            ["Deployments / week", t.perWeek],
            ["Median lead", hours(t.medianHours)],
            ["Change failure rate", percent(t.failureRate)],
            ["Mean time to restore", hours(t.restoreHours)],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-ink-muted">{label}</dt>
              <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="my-4 overflow-x-auto">
          <table
            aria-label="Delivery by system and team"
            className="w-full whitespace-nowrap text-right text-sm tabular-nums"
          >
            <thead>
              <tr>
                {[
                  "System / team",
                  "Changes",
                  "Runs / week",
                  "Median lead",
                  "Failure rate",
                  "Mean restore",
                ].map((label) => (
                  <th key={label} scope="col" className="px-2 py-2 first:text-left">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={JSON.stringify([row.system, row.team])}
                  className={row.team === null ? "bg-surface-muted font-semibold" : "text-ink-muted"}
                >
                  <th scope="row" className="px-2 py-2 text-left font-medium">
                    {row.team === null ? row.system : row.system + " · " + row.team}
                  </th>
                  {[
                    row.changes,
                    row.perWeek,
                    hours(row.medianHours),
                    percent(row.failureRate),
                    hours(row.restoreHours),
                  ].map((v, i) => (
                    <td key={["changes", "frequency", "lead", "failure", "restore"][i]} className="px-2 py-2">
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-ink-muted">
          Includes release deployments and import history. Lead starts at export. Failures include rollbacks.
          Restore measures time from deployment to completed rollback or successful retry of the same change.
          A dash means there is no measurement.
        </p>
      </Panel>
      <Calendar key={target + days} system={target} days={calendar[target] ?? []} />
      <Panel id="weekly-digest" title="Weekly email digest">
        <p className="mb-3 text-sm">Get last week’s delivery results and current drift every Monday (UTC).</p>
        {digest.reason ? <p className="text-sm text-ink-muted">{digest.reason}</p> : null}
        {digest.canVerify ? (
          verify.isSuccess ? (
            <p role="status">Check your inbox for the verification link, then return here to subscribe.</p>
          ) : (
            <Button disabled={verify.isPending} onClick={() => verify.mutate()}>
              Send verification link
            </Button>
          )
        ) : null}
        {verify.isError ? <p role="alert">{verify.error.message}</p> : null}
        {digest.enabled || !digest.reason ? (
          <Button disabled={toggle.isPending} onClick={() => toggle.mutate(!digest.enabled)}>
            {digest.enabled ? "Unsubscribe" : "Subscribe to weekly digest"}
          </Button>
        ) : null}
        {toggle.isError ? <p role="alert">{toggle.error.message}</p> : null}
      </Panel>
    </>
  );
}

export function DriftHistory() {
  const q = useQuery({
    queryKey: ["drift-scans"],
    queryFn: () => api<{ history: Scan[] }>("/analytics/drift"),
    refetchInterval: 300000,
  });
  const [latest, previous] = q.data?.history ?? [];
  return (
    <Panel id="scheduled-drift" title="Hourly drift comparisons">
      {latest ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-ink-muted">
            Scanned <LocalTime iso={latest.at} />. Differences can include changes still awaiting promotion.
          </p>
          {!latest.comparisons.length ? <p>No matching systems on this landscape.</p> : null}
          {latest.comparisons.map((x) => {
            const prior = previous?.comparisons.find((p) => p.left === x.left && p.right === x.right);
            const delta = prior ? x.total - prior.total : null;
            return (
              <details key={x.left + "/" + x.right} className="rounded-md border border-border p-3">
                <summary className="cursor-pointer font-medium">
                  {x.left} vs {x.right} · {x.axis} · {x.total} differences{" "}
                  {delta === null ? "" : "(" + (delta > 0 ? "+" : "") + delta + " since previous scan)"}
                </summary>
                <p className="my-2">
                  {x.onlyLeft} only in {x.left} · {x.onlyRight} only in {x.right} · {x.changed} version
                  mismatches · {x.customizing} customizing differences
                </p>
                <ul className="break-all font-mono text-xs">
                  {x.examples.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </details>
            );
          })}
        </div>
      ) : q.isError ? (
        <Button onClick={() => void q.refetch()}>Retry drift scan</Button>
      ) : (
        <p role="status">Loading scans…</p>
      )}
    </Panel>
  );
}
