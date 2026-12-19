"use client";

import { EmptyState, type GraphEdge, type GraphNode } from "@triage/ui";
import { useEffect, useMemo, useState } from "react";
import { FlowGraph } from "@/components/graphs";
import { api } from "@/lib/client-api";
import type { BlastRadius, ChangeDetail } from "@/lib/types";

const ASK_EVERY_MS = 3000;
const ASKS = 60;

const SHOWN = 14;

const ENTRY: Record<string, [one: string, many: string]> = {
  program: ["program", "programs"],
  transaction: ["transaction", "transactions"],
  service: ["service", "services"],
  job: ["job", "jobs"],
  report: ["report", "reports"],
  function: ["remote function", "remote functions"],
};

const entryText = (kind: string, n: number) => {
  const [one, many] = ENTRY[kind] ?? [kind, kind];
  return `${n} ${n === 1 ? one : many}`;
};

/**
 * The blast radius (I.4 screen 1): what in the target system uses what this change touches, up to four
 * calls away, as a small graph from the changed objects out. The nearest few are drawn; the counts
 * cover all of them.
 */
export function BlastRadiusPanel({
  blast: first,
  pending: firstPending = false,
  change,
  target,
}: {
  blast: BlastRadius | null;
  /** The target's code was still loading when the page was read: ask again until it has loaded. */
  pending?: boolean;
  change?: string;
  target?: string;
}) {
  const [blast, setBlast] = useState(first);
  const [pending, setPending] = useState(firstPending);
  useEffect(() => {
    setBlast(first);
    setPending(firstPending);
  }, [first, firstPending]);
  useEffect(() => {
    if (!pending || !change || !target) return;
    let asks = 0;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      if (stop) return;
      asks++;
      try {
        const d = await api<ChangeDetail>(
          `/changes/${encodeURIComponent(change)}?target=${encodeURIComponent(target)}`,
        );
        if (stop) return;
        if (!d.blastPending) {
          setBlast(d.blast);
          setPending(false);
          return;
        }
      } catch {
        // A busy or restarting API: ask again.
      }
      if (asks < ASKS && !stop) timer = setTimeout(ask, ASK_EVERY_MS);
      else if (!stop) setPending(false);
    };
    timer = setTimeout(ask, ASK_EVERY_MS);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [pending, change, target]);

  const graph = useMemo(() => {
    if (!blast) return undefined;
    const shown = blast.affected.slice(0, SHOWN);
    const keys = new Set([...blast.roots, ...shown.flatMap((a) => a.path)]);
    const nodes: GraphNode[] = [...keys].map((k) => {
      const a = blast.affected.find((x) => x.key === k);
      const root = blast.roots.includes(k);
      return {
        id: k,
        title: k,
        subtitle: root
          ? "changed by this transport"
          : a?.entry
            ? `entry point: ${a.entry}`
            : `${a?.depth ?? "?"} call(s) away`,
        tone: root ? "accent" : a?.entry ? "warn" : "neutral",
        describe: root
          ? `${k}, changed by this transport`
          : `${k}, uses it ${a?.depth} call(s) away${a?.entry ? `, an entry point (${a.entry})` : ""}`,
      };
    });
    const seen = new Set<string>();
    const edges: GraphEdge[] = [];
    for (const a of shown)
      for (let i = 0; i + 1 < a.path.length; i++) {
        const from = a.path[i] as string;
        const to = a.path[i + 1] as string;
        if (seen.has(`${from}>${to}`)) continue;
        seen.add(`${from}>${to}`);
        edges.push({ from, to, describe: `${to} uses ${from}` });
      }
    return { nodes, edges };
  }, [blast]);

  const entries = blast ? Object.entries(blast.entryPoints).filter(([, n]) => n > 0) : [];
  return (
    <section aria-labelledby="blast-title" className="rounded-md border border-border bg-surface shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 pt-5">
        <h2 id="blast-title" className="text-base font-semibold tracking-tight">
          Blast radius
        </h2>
        {blast ? (
          <span className="text-xs text-ink-subtle">
            in {blast.system} · {blast.total} object{blast.total === 1 ? "" : "s"} affected
          </span>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 px-5 py-4">
        {pending ? (
          <p role="status" className="text-sm text-ink-muted">
            Tracing what uses these objects: {target ?? "the target"}'s code is still loading, which takes
            about a minute after TRiage starts.
          </p>
        ) : !blast || !graph ? (
          <EmptyState title="No blast radius to show">
            The target's code for these objects isn't loaded, so their callers can't be traced.
          </EmptyState>
        ) : blast.total === 0 ? (
          <EmptyState title="Nothing else uses these objects">
            No program, class or function in {blast.system} calls what this change touches.
          </EmptyState>
        ) : (
          <>
            <p className="text-sm text-ink-muted">
              {entries.length > 0
                ? `Reaches ${entries.map(([k, n]) => entryText(k, n)).join(", ")}.`
                : "Reaches no entry point that users start directly."}{" "}
              {blast.usage30d > 0
                ? `${blast.usage30d.toLocaleString()} runs in the last 30 days${blast.usageSynthetic ? " (sample usage data)" : ""}.`
                : ""}
            </p>
            <FlowGraph
              nodes={graph.nodes}
              edges={graph.edges}
              height={300}
              label={`What uses the objects of this change in ${blast.system}: an arrow points from an object to what calls it`}
            />
            {blast.total > SHOWN ? (
              <p className="text-xs text-ink-subtle">
                The {SHOWN} nearest of {blast.total} are drawn.
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
