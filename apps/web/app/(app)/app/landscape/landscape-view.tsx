"use client";

import {
  Badge,
  EmptyState,
  ErrorState,
  type GraphEdge,
  type GraphNode,
  Panel,
  SkeletonLines,
} from "@triage/ui";
import { AlertTriangle, ShieldCheck } from "lucide-react";
import { useMemo } from "react";
import { DriftHistory } from "@/components/analytics";
import { FlowGraph } from "@/components/graphs";
import { LocalTime } from "@/components/local-time";
import { useLandscape } from "@/lib/queries";
import type { LandscapeView as Landscape } from "@/lib/types";

const KINDS = [
  {
    kind: "skipped_stage",
    label: "Skipped a stage",
    body: "in a later system without passing the one before",
  },
  {
    kind: "direct_customizing",
    label: "Changed directly",
    body: "customizing changed in QA or production, not by a transport",
  },
  {
    kind: "ahead_of_route",
    label: "Ahead of its route",
    body: "a newer version than the systems before it hold",
  },
] as const;

/**
 * The landscape (I.4 screen 6): the systems and their transport routes as a graph, what each holds
 * and waits for, and the drift radar: every way a system has strayed from its route.
 */
export function LandscapeView({ initial }: { initial?: Landscape | undefined }) {
  const { data, isPending, isError, error, refetch } = useLandscape(initial);

  const graph = useMemo(() => {
    if (!data) return undefined;
    const drift = new Map<string, number>();
    for (const d of data.drift) drift.set(d.system, (drift.get(d.system) ?? 0) + 1);
    const nodes: GraphNode[] = data.systems.map((s) => ({
      id: s.sid,
      title: `${s.sid} · ${s.role}`,
      subtitle: `client ${s.client} · ${s.imported.toLocaleString()} imports${s.waiting ? ` · ${s.waiting.toLocaleString()} waiting` : ""}`,
      tone: drift.get(s.sid) ? "warn" : s.failed ? "block" : s.role === "PRD" ? "accent" : "neutral",
      describe: `${s.sid}, ${s.role} system, client ${s.client}: ${s.imported} imports, ${s.failed} failed, ${s.waiting} waiting${drift.get(s.sid) ? `, ${drift.get(s.sid)} drift alerts` : ""}`,
    }));
    // A maintenance line (N, the release in production; N+1, the next one) is worth a label only when
    // the landscape runs both.
    const lines = new Set(data.routes.map((r) => r.line)).size > 1;
    const edges: GraphEdge[] = data.routes.flatMap((r) =>
      r.systems.slice(1).map((to, i) => ({
        from: r.systems[i] as string,
        to,
        ...(lines ? { label: `line ${r.line}` } : {}),
        describe: `Transports move from ${r.systems[i]} to ${to}${lines ? ` on maintenance line ${r.line}` : ""}`,
      })),
    );
    return { nodes, edges };
  }, [data]);

  if (isPending) return <SkeletonLines lines={6} label="Loading the landscape" />;
  if (isError) return <ErrorState message={error.message} onRetry={() => void refetch()} />;

  return (
    <div className="flex flex-col gap-6">
      <Panel id="routes" title="Systems and routes">
        {graph ? (
          <FlowGraph
            nodes={graph.nodes}
            edges={graph.edges}
            height={240}
            label="The systems of the landscape: an arrow is a transport route, from development to production"
          />
        ) : null}
      </Panel>

      <Panel id="systems" title="What each system holds">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Imports, failures, waiting transports and drift per system</caption>
            <thead>
              <tr className="text-left text-xs text-ink-subtle">
                {[
                  "System",
                  "Role",
                  "Imports",
                  "Failed",
                  "Waiting",
                  "Changed directly",
                  "Last import",
                  "Components",
                ].map((h) => (
                  <th key={h} scope="col" className="py-1.5 pr-4 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {data.systems.map((s) => (
                <tr key={s.sid} className="border-t border-border align-top">
                  <th scope="row" className="py-2 pr-4 text-left font-mono font-medium">
                    {s.sid}
                  </th>
                  <td className="py-2 pr-4">
                    {s.role} <span className="text-xs text-ink-subtle">· {s.client}</span>
                  </td>
                  <td className="py-2 pr-4">{s.imported.toLocaleString()}</td>
                  <td className="py-2 pr-4">{s.failed ? <Badge tone="block">{s.failed}</Badge> : "0"}</td>
                  <td className="py-2 pr-4">{s.waiting.toLocaleString()}</td>
                  <td className="py-2 pr-4">
                    {s.directCustomizing ? <Badge tone="warn">{s.directCustomizing}</Badge> : "0"}
                  </td>
                  <td className="py-2 pr-4 text-xs">
                    {s.lastImportAt ? <LocalTime iso={s.lastImportAt} style="date" /> : "never"}
                  </td>
                  <td className="py-2 pr-4 font-mono text-xs text-ink-muted">
                    {Object.entries(s.components)
                      .map(([c, v]) => `${c} ${v}`)
                      .join(", ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel id="drift-radar" title="Drift radar">
        {data.drift.length === 0 ? (
          <EmptyState icon={<ShieldCheck aria-hidden="true" className="size-4 text-pass" />} title="No drift">
            Every system holds what its route says it should.
          </EmptyState>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Drift alerts by kind and system</caption>
                <thead>
                  <tr className="text-left text-xs text-ink-subtle">
                    <th scope="col" className="py-1.5 pr-4 font-semibold">
                      Kind
                    </th>
                    {data.systems.map((s) => (
                      <th key={s.sid} scope="col" className="py-1.5 pr-4 font-mono font-semibold">
                        {s.sid}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {KINDS.map((k) => (
                    <tr key={k.kind} className="border-t border-border">
                      <th scope="row" className="py-2 pr-4 text-left font-normal">
                        {k.label} <span className="block text-xs text-ink-subtle">{k.body}</span>
                      </th>
                      {data.systems.map((s) => {
                        const n = data.drift.filter((d) => d.kind === k.kind && d.system === s.sid).length;
                        return (
                          <td key={s.sid} className="py-2 pr-4">
                            {n ? <Badge tone="warn">{n}</Badge> : <span className="text-ink-subtle">0</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="flex flex-col gap-2">
              {data.drift.slice(0, 50).map((d) => (
                <li
                  key={`${d.system}-${d.kind}-${d.transport ?? ""}-${d.object ?? ""}`}
                  className="flex items-start gap-2 text-sm"
                >
                  <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warn" />
                  <span>
                    <span className="font-mono text-xs">{d.system}</span> {d.detail}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Panel>
      <DriftHistory />
      <p className="text-xs text-ink-subtle">Data: {data.about}.</p>
    </div>
  );
}
