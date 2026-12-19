"use client";

import {
  CLEAN_CORE_WORDS,
  CleanCoreBadge,
  EmptyState,
  ErrorState,
  Panel,
  Select,
  SkeletonLines,
} from "@triage/ui";
import { ChevronDown, ChevronRight, Download, Leaf } from "lucide-react";
import { parseAsString, useQueryState } from "nuqs";
import { useId, useState } from "react";
import { LevelTrend } from "@/components/charts/level-trend";
import { UseLine } from "@/components/clean-core";
import { noCatalog, useCleanCore, useCleanCorePackage, useCleanCoreTrend, useLandscape } from "@/lib/queries";
import type { CleanCoreLevel, CleanCoreSystem } from "@/lib/types";

const LEVELS: CleanCoreLevel[] = ["A", "B", "C", "D"];
const short = (commit: string | null) => (commit ? commit.slice(0, 7) : "unknown");

/**
 * Clean core (P10, M9): a system's code by level, its packages worst first with their objects and
 * worst uses, SARIF per package, and the trend of the levels over the system's history.
 */
export function CleanCoreView({
  initial,
  system: asked,
}: {
  initial?: CleanCoreSystem | undefined;
  system?: string | undefined;
}) {
  const [system, setSystem] = useQueryState("system", parseAsString.withOptions({ history: "replace" }));
  const sid = system?.toUpperCase() || asked || undefined;
  const { data, isPending, isError, error, refetch } = useCleanCore(
    sid,
    initial && (!sid || initial.system === sid) ? initial : undefined,
  );
  const landscape = useLandscape();
  const selectId = useId();

  if (isError && noCatalog(error))
    return (
      <Panel id="no-catalog" title="The Cloudification Repository isn't loaded">
        <EmptyState
          title="No levels without SAP's repository"
          icon={<Leaf aria-hidden="true" className="size-4" />}
        >
          TRiage reads clean-core levels from SAP&apos;s Cloudification Repository, which{" "}
          <code className="font-mono text-xs">pnpm ingest</code> fetches into data/catalog at a pinned commit.
        </EmptyState>
      </Panel>
    );
  if (isPending) return <SkeletonLines lines={6} label="Reading the system's code" />;
  if (isError) return <ErrorState message={error.message} onRetry={() => void refetch()} />;

  const systems = landscape.data?.systems ?? [];
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={selectId} className="text-xs font-medium text-ink-muted">
            System
          </label>
          <Select
            id={selectId}
            className="w-auto"
            value={data.system}
            onChange={(e) => void setSystem(e.target.value)}
          >
            {(systems.length ? systems : [{ sid: data.system, role: "" }]).map((s) => (
              <option key={s.sid} value={s.sid}>
                {s.sid}
                {s.role ? ` · ${s.role}` : ""}
              </option>
            ))}
          </Select>
        </div>
        <p className="text-xs text-ink-subtle">
          SAP Cloudification Repository at commit{" "}
          <span className="font-mono">{short(data.catalog.commit)}</span>,{" "}
          {data.catalog.entries.toLocaleString()} objects.
        </p>
      </div>

      <Panel id="levels" title={`${data.system}'s code by level`}>
        <div className="flex flex-col gap-4">
          <p className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
            <CleanCoreBadge level={data.rollup.level} note="it uses no SAP object" />
            {data.rollup.objects.toLocaleString()} code objects, {data.rollup.none.toLocaleString()} of them
            using no SAP object.
          </p>
          <ul className="grid gap-3 sm:grid-cols-4">
            {LEVELS.map((l) => (
              <li key={l} className="flex flex-col gap-1 rounded-md border border-border p-3">
                <span className="flex items-center justify-between gap-2">
                  <CleanCoreBadge level={l} compact />
                  <span className="text-xl font-semibold tabular-nums">
                    {data.rollup.counts[l].toLocaleString()}
                  </span>
                </span>
                <span className="text-xs text-ink-muted">
                  objects at Level {l}: {CLEAN_CORE_WORDS[l]}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </Panel>

      <Trend system={data.system} />
      <Packages data={data} />
    </div>
  );
}

function Packages({ data }: { data: CleanCoreSystem }) {
  const [open, setOpen] = useState<string>();
  return (
    <Panel id="packages" title="Packages, worst first" contentClassName="px-0">
      {data.packages.length === 0 ? (
        <EmptyState title="No custom code" className="px-5">
          {data.system} has no code objects in the customer namespace.
        </EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-sm">
            <caption className="sr-only">Packages of {data.system} by clean-core level</caption>
            <thead>
              <tr className="border-b border-border text-left text-xs text-ink-subtle">
                <th scope="col" className="px-5 py-2 font-semibold">
                  Package
                </th>
                <th scope="col" className="py-2 font-semibold">
                  Level
                </th>
                {LEVELS.map((l) => (
                  <th
                    key={l}
                    scope="col"
                    className="hidden w-14 py-2 pl-3 text-right font-semibold sm:table-cell"
                  >
                    {l}
                  </th>
                ))}
                <th scope="col" className="px-5 py-2 text-right font-semibold">
                  Objects
                </th>
              </tr>
            </thead>
            <tbody>
              {data.packages.map((p) => {
                const expanded = open === p.package;
                return (
                  <PackageRows
                    key={p.package}
                    system={data.system}
                    pkg={p}
                    expanded={expanded}
                    onToggle={() => setOpen(expanded ? undefined : p.package)}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function PackageRows({
  system,
  pkg,
  expanded,
  onToggle,
}: {
  system: string;
  pkg: CleanCoreSystem["packages"][number];
  expanded: boolean;
  onToggle: () => void;
}) {
  const detailId = useId();
  return (
    <>
      <tr className="border-b border-border">
        <td className="px-5 py-2">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={expanded ? detailId : undefined}
            className="flex items-center gap-1 rounded-sm font-mono text-xs text-accent-text hover:underline"
          >
            {expanded ? (
              <ChevronDown aria-hidden="true" className="size-3.5" />
            ) : (
              <ChevronRight aria-hidden="true" className="size-3.5" />
            )}
            {pkg.package}
          </button>
        </td>
        <td className="py-2">
          <CleanCoreBadge level={pkg.level} compact note="its objects use no SAP object" />
        </td>
        {LEVELS.map((l) => (
          <td key={l} className="hidden w-14 py-2 pl-3 text-right tabular-nums text-ink-muted sm:table-cell">
            {pkg.counts[l] || "–"}
          </td>
        ))}
        <td className="px-5 py-2 text-right tabular-nums">{pkg.objects}</td>
      </tr>
      {expanded ? (
        <tr id={detailId}>
          <td colSpan={7} className="border-b border-border bg-surface-muted/60 px-5 py-3">
            <PackageObjects system={system} pkg={pkg.package} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function PackageObjects({ system, pkg }: { system: string; pkg: string }) {
  const { data, isPending, isError, error, refetch } = useCleanCorePackage(system, pkg);
  if (isPending) return <SkeletonLines lines={3} label={`Reading ${pkg}`} />;
  if (isError) return <ErrorState message={error.message} onRetry={() => void refetch()} />;
  const sarif = `/v1/packages/${encodeURIComponent(pkg)}/clean-core?system=${encodeURIComponent(system)}&format=sarif`;
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {data.objects.map((o) => (
          <li key={o.key} className="flex flex-col gap-1">
            <span className="flex flex-wrap items-center gap-2">
              <CleanCoreBadge level={o.level} compact note="it uses no SAP object" />
              <span className="font-mono text-xs">{o.key}</span>
              {o.cloud ? <span className="text-xs text-ink-subtle">ABAP Cloud</span> : null}
              <span className="text-xs text-ink-subtle">
                {o.uses} SAP object{o.uses === 1 ? "" : "s"} used
              </span>
            </span>
            {o.worst.length ? (
              <ul className="flex flex-col gap-0.5 pl-6 text-xs text-ink-muted">
                {o.worst.map((u) => (
                  <li key={`${u.object}|${u.write ? "w" : "r"}`}>
                    <UseLine use={u} />
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      <a
        href={sarif}
        download={`${pkg.toLowerCase()}-clean-core.sarif`}
        className="flex items-center gap-1.5 self-start text-xs text-accent-text hover:underline"
      >
        <Download aria-hidden="true" className="size-3.5" />
        SARIF for {pkg}
      </a>
    </div>
  );
}

function Trend({ system }: { system: string }) {
  const { data, isPending, isError, error, refetch } = useCleanCoreTrend(system);
  return (
    <Panel id="trend" title="Trend" busy={data?.status === "pending"}>
      {isPending ? (
        <SkeletonLines lines={4} label="Reading the history" />
      ) : isError ? (
        <ErrorState message={error.message} onRetry={() => void refetch()} />
      ) : data.status === "pending" ? (
        <div className="flex flex-col gap-2 text-sm text-ink-muted" role="status">
          <SkeletonLines lines={3} label="Grading the history" />
          <p>
            Grading every version {system} ever ran: {data.done.toLocaleString()} so far. The trend shows when
            they&apos;re all graded.
          </p>
        </div>
      ) : data.status === "failed" ? (
        <ErrorState title="Grading the history failed" message={data.error} />
      ) : data.points.length === 0 ? (
        <EmptyState title="No history to chart">
          No imports into {system} carry a date, so there is no month to show. With a replayed history the
          trend shows the levels month by month.
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-2">
          <LevelTrend points={data.points} system={system} />
          <p className="text-xs text-ink-subtle">
            {data.versions.toLocaleString()} versions graded. A month counts the objects {system} held at its
            end.
          </p>
        </div>
      )}
    </Panel>
  );
}
