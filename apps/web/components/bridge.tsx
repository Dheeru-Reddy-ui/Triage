"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Panel } from "@triage/ui";
import { useState } from "react";
import { api } from "@/lib/client-api";
import { LocalTime } from "./local-time";

type Agent = {
  id: string;
  system: string;
  package: string;
  expiresAt: string;
  revokedAt: string | null;
  lastSeen: string | null;
  results: { transport: string; expected: string; actual: string | null; ms: number | null }[];
};
type Run = {
  id: string;
  agentId: string;
  transport: string;
  verdict: string;
  qa: string;
  prod: string;
  completedAt: string;
  checks: {
    tests: number;
    alerts: number;
    atc: number;
    critical: number;
    qaSnapshot: string;
    prodSnapshot: string;
  };
};
type Data = { agents: Agent[]; recent: Run[] };
const useBridge = () =>
  useQuery({ queryKey: ["bridge"], queryFn: () => api<Data>("/bridge"), refetchInterval: 15000 });
const field = "block w-full rounded-md border border-border bg-surface p-2 text-sm";
export function BridgeSettings() {
  const client = useQueryClient();
  const q = useBridge();
  const [token, setToken] = useState("");
  const [confirm, setConfirm] = useState("");
  const enroll = useMutation({
    mutationFn: async (form: FormData) => {
      const cases = String(form.get("cases"))
        .trim()
        .toUpperCase()
        .split(/\r?\n/)
        .map((line) => {
          const [transport, expected, ...rest] = line.trim().split(/[,\s]+/);
          if (rest.length) throw Error("Use one transport and optional decision per line.");
          return { transport, expected };
        });
      const result = await api<{ token: string }>("/bridge", {
        method: "POST",
        body: {
          system: String(form.get("system")).trim().toUpperCase(),
          package: String(form.get("package")).trim().toUpperCase(),
          cases,
        },
      });
      setToken(result.token);
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ["bridge"] }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api("/bridge/" + id, { method: "DELETE" }),
    onSuccess: () => {
      setConfirm("");
      setToken("");
      return client.invalidateQueries({ queryKey: ["bridge"] });
    },
  });
  return (
    <Panel id="bridge-settings" title="SAP Bridge">
      <form
        className="grid gap-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          enroll.mutate(new FormData(e.currentTarget));
        }}
      >
        <label>
          DEV system ID
          <input className={field} name="system" required maxLength={3} placeholder="D01" />
        </label>
        <label>
          Approved package
          <input name="package" required className={field} placeholder="ZTEAM" />
        </label>
        <label>
          Allowed transports
          <textarea name="cases" required className={field} rows={4} placeholder="D01K900001" />
        </label>
        <p className="text-xs text-ink-muted">
          One transport per line. To register set L, append PASS, WARN or BLOCK to exactly 20 distinct
          transports. These expectations are fixed at enrollment. The credential permits review submission for
          90 days.
        </p>
        <Button type="submit" disabled={!!token || enroll.isPending}>
          Enroll agent
        </Button>
        {enroll.isError ? <p role="alert">{enroll.error.message}</p> : null}
      </form>
      {token ? (
        <div className="mt-3 grid gap-2">
          <label>
            Save this secret now. It is shown once.
            <textarea className={field} readOnly value={token} />
          </label>
          <Button onClick={() => setToken("")}>Dismiss secret</Button>
        </div>
      ) : null}
      {q.isError || revoke.isError ? <p role="alert">Unable to update the agent list.</p> : null}
      {q.data?.agents.map((a) => (
        <div
          className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-sm"
          key={a.id}
        >
          <span>
            {a.system} · {a.package} · {a.id.slice(0, 8)} ·{" "}
            {a.revokedAt ? (
              "Revoked"
            ) : (
              <>
                Expires <LocalTime iso={a.expiresAt} />
              </>
            )}
          </span>
          {!a.revokedAt ? (
            confirm === a.id ? (
              <>
                <Button disabled={revoke.isPending} onClick={() => revoke.mutate(a.id)}>
                  Confirm revocation
                </Button>
                <Button onClick={() => setConfirm("")}>Cancel</Button>
              </>
            ) : (
              <Button onClick={() => setConfirm(a.id)}>Revoke</Button>
            )
          ) : null}
        </div>
      ))}
    </Panel>
  );
}

function Evidence({ id }: { id: string }) {
  const q = useQuery({
    queryKey: ["bridge-review", id],
    queryFn: () =>
      api<{
        change: string;
        target: string;
        diffs: { object: string; lines: { op: string; text: string }[] }[];
        decision: string;
        basis: string;
        gate: { findings: { message: string; object?: string }[] };
      }>("/reviews/" + id),
  });
  if (!q.data) return <p role="status">{q.isError ? "Review unavailable" : "Loading review…"}</p>;
  return (
    <div className="my-2 break-words text-sm">
      <h4 className="font-semibold">
        {q.data.change} · {q.data.target}
      </h4>
      <strong>{q.data.decision}</strong> · {q.data.basis}
      {q.data.diffs.map((d) => (
        <details key={d.object}>
          <summary className="cursor-pointer py-2">{d.object}</summary>
          <pre className="overflow-auto rounded-md bg-surface-muted p-2 text-xs">
            {d.lines.map((l) => l.op + " " + l.text).join("\n")}
          </pre>
        </details>
      ))}
      {q.data.gate.findings.map((f) => (
        <p key={f.object + f.message}>
          {f.object} {f.message}
        </p>
      ))}
    </div>
  );
}
export function BridgeResults({ review }: { review?: string }) {
  const q = useBridge();
  const [selected, setSelected] = useState(review);
  return (
    <Panel id="bridge" title="Live set L · SAP Bridge">
      {q.isError ? (
        <Button onClick={() => void q.refetch()}>Retry bridge results</Button>
      ) : !q.data ? (
        <p role="status">Loading agent status…</p>
      ) : (
        <>
          {!q.data.agents.length ? (
            <p className="text-sm">
              No live results yet. Connect a DEV agent in enterprise settings to evaluate 20 changes against
              shadow QA and production.
            </p>
          ) : null}
          {q.data.agents.map((a) => {
            const done = a.results.filter((r) => r.actual);
            return (
              <div className="mb-4 text-sm" key={a.id}>
                <h3 className="font-semibold">
                  {a.system} · {a.package} · {a.id.slice(0, 8)} {a.revokedAt ? "· Revoked" : ""}
                </h3>
                {a.lastSeen ? (
                  <>
                    Last contact <LocalTime iso={a.lastSeen} />
                  </>
                ) : (
                  "Awaiting first contact"
                )}
                {a.results.length ? (
                  <details>
                    <summary className="cursor-pointer py-2">
                      First reviews · {done.length}/20 received ·{" "}
                      {done.filter((r) => r.actual === r.expected).length} exact matches ·{" "}
                      {done.filter((r) => r.ms !== null && r.ms < 60000).length} under 60 s from SAP edit
                    </summary>
                    <ul>
                      {a.results.map((r) => (
                        <li key={r.transport}>
                          {r.transport} · Expected {r.expected} · {r.actual ?? "Pending"}{" "}
                          {r.ms === null ? (r.actual ? "· Timing unavailable" : "") : "· " + r.ms + " ms"}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  <p>No labelled cases registered.</p>
                )}
              </div>
            );
          })}
          {q.data.recent.length ? <h3 className="font-semibold">Recent DEV reviews</h3> : null}
          {selected && !q.data.recent.some((r) => r.qa === selected || r.prod === selected) ? (
            <Evidence id={selected} />
          ) : null}
          {q.data.recent.map((r) => (
            <div key={r.id} className="flex flex-col gap-2 border-t border-border py-3 text-sm">
              <span>
                {r.transport} · <strong>{r.verdict}</strong> · <LocalTime iso={r.completedAt} />
              </span>
              <span>
                ATC findings {r.checks.atc} ({r.checks.critical} high priority) · ABAP Unit tests{" "}
                {r.checks.tests} · Alerts {r.checks.alerts}
              </span>
              <div className="flex flex-wrap gap-3">
                {[
                  ["QA", r.qa, r.checks.qaSnapshot],
                  ["Production", r.prod, r.checks.prodSnapshot],
                ].map(([label, id, date]) => (
                  <button
                    key={id}
                    type="button"
                    className="text-accent-text underline"
                    aria-expanded={selected === id}
                    onClick={() => setSelected(selected === id ? undefined : id)}
                  >
                    {label} snapshot {date?.slice(0, 10)}
                  </button>
                ))}
              </div>
              {selected && (selected === r.qa || selected === r.prod) ? <Evidence id={selected} /> : null}
            </div>
          ))}
        </>
      )}
    </Panel>
  );
}
