"use client";

import { EmptyState, ErrorState, Panel, Select, StatusPill } from "@triage/ui";
import { AlertTriangle, ArrowRight, CircleDashed, ShieldCheck, UserRound } from "lucide-react";
import Link from "next/link";
import { parseAsInteger, parseAsString, useQueryStates } from "nuqs";
import { useId } from "react";
import { Executive } from "@/components/analytics";
import { HeatmapTable } from "@/components/charts/heatmap-table";
import { WeeklyChart } from "@/components/charts/weekly-chart";
import { LocalTime } from "@/components/local-time";
import { useDashboard } from "@/lib/queries";
import type { Dashboard } from "@/lib/types";

const PERIODS = [30, 90, 365] as const;
const FILTERS = { target: parseAsString.withDefault(""), days: parseAsInteger.withDefault(90) };

const DRIFT: Record<string, string> = {
  skipped_stage: "Skipped a stage",
  direct_customizing: "Changed directly",
  ahead_of_route: "Ahead of its route",
};

/** Hours as people say them: "36 h", "12 days". */
function duration(h: number): string {
  if (h < 48) return `${Math.round(h)} h`;
  const d = h / 24;
  return d < 100 ? `${Math.round(d)} days` : `${Math.round(d).toLocaleString()} days`;
}

/**
 * The dashboard (I.4 screen 3): is the next release ready, how delivery is going, where findings
 * cluster, what was reviewed lately and what drifted. One filter row scopes everything (dataviz).
 */
export function DashboardView({ initial }: { initial?: Dashboard | undefined }) {
  const [f, setF] = useQueryStates(FILTERS, { history: "replace" });
  const target = f.target || undefined;
  const days = PERIODS.includes(f.days as (typeof PERIODS)[number]) ? f.days : 90;
  const usesInitial = initial && (!target || target === initial.target) && days === initial.days;
  const { data, isError, error, refetch, isFetching } = useDashboard(
    target,
    days,
    usesInitial ? initial : undefined,
  );
  const targetId = useId();
  const periodId = useId();

  if (isError && !data)
    return (
      <Panel id="dashboard-error" title="Dashboard">
        <ErrorState message={error.message} onRetry={() => void refetch()} />
      </Panel>
    );

  const r = data?.readiness;
  const d = data?.delivery;
  return (
    <div className="flex flex-col gap-6" aria-busy={isFetching || undefined}>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={targetId} className="text-xs font-medium text-ink-muted">
            Release into
          </label>
          <Select
            id={targetId}
            className="w-auto"
            value={data?.target ?? f.target}
            onChange={(e) => void setF({ target: e.target.value })}
          >
            {(data?.heatmap.systems ?? []).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={periodId} className="text-xs font-medium text-ink-muted">
            Period
          </label>
          <Select
            id={periodId}
            className="w-auto"
            value={days}
            onChange={(e) => void setF({ days: Number(e.target.value) })}
          >
            {PERIODS.map((p) => (
              <option key={p} value={p}>
                Last {p} days
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className={isFetching && data ? "opacity-60 transition-opacity" : "transition-opacity"}>
        <div className="grid gap-6 xl:grid-cols-2">
          <Panel
            id="readiness"
            title={`Ready for ${data?.target ?? "production"}?`}
            className="xl:col-span-2"
          >
            {!r || !data ? (
              <ReadinessSkeleton />
            ) : (
              <div className="flex flex-col gap-5" data-tour="readiness">
                <div className="flex flex-wrap items-end gap-x-10 gap-y-4">
                  <div className="flex flex-col">
                    <span className="text-sm text-ink-muted">Waiting for {data.target}</span>
                    <span className="text-[3rem] leading-none font-semibold">
                      {r.waiting.toLocaleString()}
                    </span>
                    <span className="text-xs text-ink-subtle">released, not yet imported</span>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4">
                    <Tile
                      label={`Already in ${r.previous ?? "QA"}`}
                      value={r.passedPrevious}
                      icon={<ShieldCheck aria-hidden="true" className="size-4 text-pass" />}
                    />
                    <Tile
                      label="Blocked"
                      value={r.reviewed.BLOCK}
                      icon={<AlertTriangle aria-hidden="true" className="size-4 text-block" />}
                    />
                    <Tile
                      label="Needs a human"
                      value={r.needsHuman}
                      icon={<UserRound aria-hidden="true" className="size-4 text-warn" />}
                    />
                    <Tile
                      label="Not reviewed"
                      value={r.unreviewed}
                      icon={<CircleDashed aria-hidden="true" className="size-4 text-ink-subtle" />}
                    />
                  </dl>
                </div>
                <div>
                  <h3 className="mb-1 text-sm font-semibold">Next up</h3>
                  {r.next.length === 0 ? (
                    <EmptyState title={`Nothing is waiting for ${data.target}`} />
                  ) : (
                    <ul className="flex flex-col divide-y divide-border">
                      {r.next.map((c) => (
                        <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                          <Link
                            data-nav-item
                            href={`/app/changes/${c.id}?target=${data.target}`}
                            className="rounded-sm font-mono text-xs text-accent-text hover:underline"
                          >
                            {c.id}
                          </Link>
                          <span className="min-w-0 flex-1 truncate">{c.description}</span>
                          <span className="text-xs text-ink-subtle">{c.author}</span>
                          {c.inPrevious ? (
                            <span className="text-xs text-ink-subtle">in {r.previous}</span>
                          ) : null}
                          {c.latest ? (
                            <StatusPill
                              size="sm"
                              decision={c.latest.decision}
                              needsHuman={c.latest.needsHuman}
                            />
                          ) : (
                            <span className="text-xs text-ink-subtle">Not reviewed</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {r.waiting > r.next.length ? (
                    <Link
                      href="/app/changes?stage=waiting"
                      className="mt-2 inline-flex items-center gap-1 text-sm text-accent-text hover:underline"
                    >
                      All {r.waiting.toLocaleString()} waiting{" "}
                      <ArrowRight aria-hidden="true" className="size-4" />
                    </Link>
                  ) : null}
                </div>
              </div>
            )}
          </Panel>

          <Panel id="delivery" title={`Delivery into ${data?.target ?? "production"}`}>
            {!d || !data ? (
              <ReadinessSkeleton />
            ) : (
              <div className="flex flex-col gap-5" data-tour="delivery">
                <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
                  <Tile
                    label="Deployments"
                    value={d.deployments}
                    note={`${d.perWeek} a week · ${d.changes} transports`}
                  />
                  <Tile
                    label="Lead time, median"
                    value={d.leadTimeHours ? duration(d.leadTimeHours.median) : "–"}
                    note={
                      d.leadTimeHours
                        ? `p90 ${duration(d.leadTimeHours.p90)}, export to import`
                        : "nothing imported"
                    }
                  />
                  <Tile
                    label="Change failure rate"
                    value={
                      d.changeFailureRate === null ? "–" : `${Math.round(d.changeFailureRate * 1000) / 10}%`
                    }
                    note="imports ending RC 8 or 12"
                  />
                  <Tile label="Failed imports" value={d.failedImports} note={`in the last ${d.days} days`} />
                </dl>
                <WeeklyChart weekly={d.weekly} target={data.target} />
                <p className="text-xs text-ink-subtle">
                  Measured from the import history of {data.target}, not from a form. A deployment is one
                  import run; lead time runs from a transport's export to its import. The replayed open-source
                  history moves into {data.target} in a few large batches, so deployments are rare and lead
                  times long.
                </p>
              </div>
            )}
          </Panel>

          <Panel id="heatmap" title="Where findings cluster">
            {!data ? <ReadinessSkeleton /> : <HeatmapTable heatmap={data.heatmap} days={data.days} />}
          </Panel>

          <Panel id="recent" title="Recent reviews">
            {!data ? (
              <ReadinessSkeleton />
            ) : data.recent.length === 0 ? (
              <EmptyState
                title="No reviews yet"
                action={
                  <Link href="/app/changes" className="text-sm text-accent-text underline">
                    Pick a change to review
                  </Link>
                }
              />
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {data.recent.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                    <Link
                      data-nav-item
                      href={
                        x.via === "bridge"
                          ? `/app/evals?review=${x.id}#bridge`
                          : `/app/changes/${x.change}?target=${x.target}&review=${x.id}`
                      }
                      className="rounded-sm font-mono text-xs text-accent-text hover:underline"
                    >
                      {x.change}
                    </Link>
                    <span className="text-xs text-ink-subtle">to {x.target}</span>
                    <StatusPill size="sm" decision={x.decision} needsHuman={x.needsHuman} />
                    <span className="ml-auto text-xs text-ink-subtle">
                      {x.via} · <LocalTime iso={x.createdAt} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel id="drift" title="Drift">
            {!data ? (
              <ReadinessSkeleton />
            ) : data.drift.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck aria-hidden="true" className="size-4 text-pass" />}
                title="No drift"
              >
                Every system holds what its route says it should: nothing skipped a stage, nothing was changed
                directly in QA or production.
              </EmptyState>
            ) : (
              <ul className="flex flex-col gap-2">
                {data.drift.map((x) => (
                  <li
                    key={`${x.system}-${x.kind}-${x.transport ?? x.object}`}
                    className="flex flex-col text-sm"
                  >
                    <span className="flex items-center gap-2 font-medium">
                      <AlertTriangle aria-hidden="true" className="size-4 text-warn" />
                      {DRIFT[x.kind] ?? x.kind} · <span className="font-mono text-xs">{x.system}</span>
                    </span>
                    <span className="text-xs text-ink-muted">{x.detail}</span>
                  </li>
                ))}
                {data.driftTotal > data.drift.length ? (
                  <li>
                    <Link href="/app/landscape" className="text-sm text-accent-text hover:underline">
                      All {data.driftTotal} drift alerts
                    </Link>
                  </li>
                ) : null}
              </ul>
            )}
          </Panel>
        </div>
      </div>
      {data ? <Executive days={days} target={data.target} /> : null}
      {data ? <p className="text-xs text-ink-subtle">Data: {data.about}.</p> : null}
    </div>
  );
}

function Tile({
  label,
  value,
  note,
  icon,
}: {
  label: string;
  value: number | string;
  note?: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="flex items-center gap-1.5 text-sm text-ink-muted">
        {icon}
        {label}
      </dt>
      <dd className="text-2xl font-semibold">{typeof value === "number" ? value.toLocaleString() : value}</dd>
      {note ? <dd className="text-xs text-ink-subtle">{note}</dd> : null}
    </div>
  );
}

function ReadinessSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col gap-2">
      <span className="block h-10 w-24 animate-pulse rounded-sm bg-surface-muted motion-reduce:animate-none" />
      <span className="block h-3.5 w-full animate-pulse rounded-sm bg-surface-muted motion-reduce:animate-none" />
      <span className="block h-3.5 w-2/3 animate-pulse rounded-sm bg-surface-muted motion-reduce:animate-none" />
    </div>
  );
}
