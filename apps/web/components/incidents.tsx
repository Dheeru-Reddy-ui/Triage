"use client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button, Panel } from "@triage/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/client-api";

type EventRow = {
  id: string;
  system: string;
  program: string;
  summary: string;
  hour: string;
  kind: string;
  detail: {
    analysis: { peak: { observed: number; expected: number; z: number; before: number; after: number } };
  };
};
type Detail = EventRow & {
  proposal: string;
  canRollback: boolean;
  rollback: string | null;
  candidates: {
    id: string;
    releaseId: string;
    ref: string;
    object: string;
    line: number;
    votes: number;
    reason: string;
    minutes: number;
  }[];
};
const outer = "mx-auto flex max-w-4xl flex-col gap-5 px-4 py-6 md:px-6 md:py-8";
const link = "font-medium text-accent-text hover:underline";
const short = (id: string) => "INC-" + id.slice(0, 8).toUpperCase();

export function IncidentList() {
  const router = useRouter();
  const q = useQuery({
    queryKey: ["incidents"],
    queryFn: () => api<{ items: EventRow[]; canIngest: boolean; demo: boolean }>("/incidents"),
    refetchInterval: 30000,
  });
  const ingest = useMutation({
    mutationFn: async (file: File | null) => {
      if (file && file.size > 32768) throw new Error("Signal files are limited to 32 KiB.");
      const hour = Math.floor(Date.now() / 3600000);
      const body = file
        ? JSON.parse(await file.text())
        : {
            program: "ZR_SD_PRICING",
            system: "K4P",
            kind: "ST22",
            code: "COMPUTE_BCD_OVERFLOW",
            line: 14,
            start: new Date((hour - 168) * 3600000).toISOString(),
            // Tied to the clock, with earlier simulated spikes left in, so a later run agrees with
            // the hours already recorded.
            counts: Array.from({ length: 169 }, (_, i) => {
              const at = hour - 168 + i;
              const past = q.data?.items.find(
                (x) =>
                  x.program === "ZR_SD_PRICING" &&
                  x.summary.startsWith("ST22 COMPUTE_BCD_OVERFLOW ") &&
                  Date.parse(x.hour) === at * 3600000,
              );
              if (past) return past.detail.analysis.peak.observed;
              return i === 168 ? 34 : Math.round(4 + 3 * Math.cos((((at % 24) - 13) * Math.PI) / 12));
            }),
          };
      return api<{ incidentId: string | null }>("/signals", { method: "POST", body });
    },
    onSuccess: async (r) => {
      await q.refetch();
      if (r.incidentId) router.push("/app/incidents/" + r.incidentId);
    },
  });
  return (
    <div className={outer}>
      <header>
        <h1 className="text-2xl font-semibold">Incidents</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Program errors compared with hourly patterns and recent deployments
        </p>
      </header>
      {q.data?.canIngest ? (
        <Panel title="Analyze program signals" id="ingest">
          <div className="flex flex-wrap items-end gap-4 text-sm">
            <label className="flex min-w-0 flex-col gap-2">
              Hourly ST22 or SM21 counts (JSON)
              <input
                type="file"
                accept=".json"
                disabled={ingest.isPending}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) ingest.mutate(f);
                  e.target.value = "";
                }}
              />
            </label>
            {q.data.demo ? (
              <Button disabled={ingest.isPending} variant="secondary" onClick={() => ingest.mutate(null)}>
                Simulate pricing spike
              </Button>
            ) : null}
          </div>
          {ingest.isPending ? (
            <p role="status">Comparing deployment windows…</p>
          ) : ingest.data && !ingest.data.incidentId ? (
            <p role="status">No anomalous spike detected.</p>
          ) : null}
          {ingest.error ? <p role="alert">{ingest.error.message}</p> : null}
        </Panel>
      ) : null}
      <Panel id="history" title="Recent incidents">
        {q.error ? (
          <p role="alert">{q.error.message}</p>
        ) : !q.data ? (
          <p>Loading incidents…</p>
        ) : !q.data.items.length ? (
          <p className="text-sm text-ink-muted">No detected incidents in this workspace.</p>
        ) : (
          <ul className="divide-y divide-border">
            {q.data.items.map((i) => (
              <li key={i.id} className="py-3">
                <Link className={link} href={"/app/incidents/" + i.id}>
                  {short(i.id)} · {i.program}
                </Link>
                <p className="text-sm">
                  {i.system} · {i.kind} · {i.detail.analysis.peak.observed} events · {i.hour}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
export function IncidentDetail({ id }: { id: string }) {
  const router = useRouter();
  const q = useQuery({
    queryKey: ["incident", id],
    queryFn: () => api<Detail>("/incidents/" + id + "/root-cause"),
    staleTime: 0,
  });
  const undo = useMutation({
    mutationFn: async (release: string) => {
      const current = await q.refetch({ throwOnError: true });
      if (current.data?.rollback !== release) throw new Error("This deployment is no longer current.");
      await api("/releases/" + release + "/rollback", {
        method: "POST",
        body: { reason: "Incident " + id + " · matching deployment and dump line" },
      });
      router.push("/app/releases/" + release);
    },
  });
  const d = q.data,
    peak = d?.detail.analysis.peak;
  return (
    <div className={outer}>
      <Link href="/app/incidents" className={link}>
        All incidents
      </Link>
      <h1 className="break-words text-2xl font-semibold">
        {short(id)} · {d?.program}
      </h1>
      {q.error ? (
        <p role="alert">{q.error.message}</p>
      ) : d && peak ? (
        <>
          <Panel id="spike" title={d.kind + " spike in " + d.system}>
            <p className="text-sm text-ink-muted">
              {d.hour} · {peak.z} robust standard deviations above baseline
            </p>
            <div className="my-4 grid gap-3">
              {[
                ["Expected", peak.expected],
                ["Observed", peak.observed],
              ].map(([label, n]) => (
                <div key={label} className="grid grid-cols-[6rem_1fr_4rem] items-center gap-2 text-sm">
                  <span>{label}</span>
                  <span className="rounded bg-surface-muted">
                    <span
                      style={{ width: (100 * Number(n)) / Math.max(1, peak.observed) + "%" }}
                      className={
                        "block h-3 rounded " + (label === "Observed" ? "bg-block-solid" : "bg-ink-subtle")
                      }
                    />
                  </span>
                  <strong>{n}</strong>
                </div>
              ))}
            </div>
            <p className="text-sm">
              Mean hourly count before the comparison window {peak.before} · During {peak.after}
            </p>
          </Panel>
          <Panel id="causes" title="Ranked deployment candidates">
            <p className="text-sm text-ink-muted">
              Three votes weigh time, changed lines and symptoms. A correlation needs verification.
            </p>
            <ol className="divide-y divide-border">
              {d.candidates.map((c) => (
                <li key={c.id + c.object} className="break-words py-3 text-sm">
                  <Link
                    href={"/app/changes/" + encodeURIComponent(c.ref) + "?target=" + d.system}
                    className={link}
                  >
                    {c.ref}
                  </Link>{" "}
                  · {c.votes}/3 votes
                  <p className="my-1 font-mono">
                    {c.object} · line {c.line}
                  </p>
                  <p>
                    {c.reason} · deployed {c.minutes} min before the end of the spike hour
                  </p>
                  <Link className={link} href={"/app/releases/" + c.releaseId}>
                    Review release
                  </Link>
                </li>
              ))}
            </ol>
            {!d.candidates.length ? <p>No matching deployment in the preceding 24 hours.</p> : null}
          </Panel>
          <Panel id="action" title="Suggested recovery">
            <p className="mb-3 text-sm">{d.proposal}</p>
            {d.canRollback && d.rollback ? (
              <Button
                disabled={undo.isPending || undo.isSuccess}
                onClick={() => {
                  if (d.rollback) undo.mutate(d.rollback);
                }}
              >
                Roll back entire release
              </Button>
            ) : null}
            {undo.error ? <p role="alert">{undo.error.message}</p> : null}
          </Panel>
        </>
      ) : (
        <p>Loading evidence…</p>
      )}
    </div>
  );
}
type Risk = {
  p: number;
  lower: number;
  upper: number;
  version: string;
  metrics: { auc: number; ece: number; coverage: number };
  drivers: { feature: string; label: string; value: number; contribution: number }[];
  context: {
    ddic: number;
    critical: number;
    depth: number;
    level: string | null;
    coverage: number;
    hoursToProduction: number | null;
  };
  similar: { id: string; summary: string }[];
};
const pct = (x: number) => (x * 100).toFixed(1) + "%";
export function RiskPanel({ change, target }: { change: string; target: string }) {
  const [enabled, setEnabled] = useState(false);
  const q = useQuery({
    queryKey: ["risk", change, target],
    enabled,
    retry: false,
    queryFn: () =>
      api<Risk>("/changes/" + encodeURIComponent(change) + "/risk?target=" + encodeURIComponent(target)),
  });
  const r = q.data;
  return (
    <Panel id="risk" title="Defect risk">
      <div className="flex flex-col gap-3 text-sm">
        {!r ? (
          <Button
            className="self-start"
            variant="secondary"
            disabled={q.isFetching}
            onClick={() => (enabled ? void q.refetch() : setEnabled(true))}
          >
            {q.isFetching ? "Estimating…" : "Estimate risk"}
          </Button>
        ) : (
          <>
            <p>
              <strong className="text-xl">{pct(r.p)}</strong> estimated defect probability
            </p>
            <p>
              90% conformal outcome interval {pct(r.lower)} – {pct(r.upper)}. This covers binary outcomes, not
              uncertainty in the probability.
            </p>
            <ul>
              {r.drivers.map((d) => (
                <li key={d.feature}>
                  {d.value.toFixed(1)} {d.label} · {d.contribution > 0 ? "raises" : "lowers"} the underlying
                  score
                </li>
              ))}
            </ul>
            <p className="text-xs text-ink-muted">
              SAP context is separate from the Git model. DDIC {r.context.ddic} · critical{" "}
              {r.context.critical} · dependency depth {r.context.depth} · clean core{" "}
              {r.context.level ?? "unknown"} · mapped tests {pct(r.context.coverage)} · time to production{" "}
              {r.context.hoursToProduction ?? "unknown"} h
            </p>
            {r.similar.map((i) => (
              <Link key={i.id} href={"/app/incidents/" + i.id} className={link}>
                {short(i.id)} · {i.summary}
              </Link>
            ))}
            <p className="break-words text-xs text-ink-muted">
              Model {r.version} · AUC {r.metrics.auc.toFixed(3)} · ECE {r.metrics.ece.toFixed(3)} · coverage{" "}
              {pct(r.metrics.coverage)}
            </p>
          </>
        )}
        {q.error ? <p role="alert">{q.error.message}</p> : null}
      </div>
    </Panel>
  );
}
