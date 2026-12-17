import { StatusPill } from "../components/status-pill";
import type { Decision } from "../review/model";
import { FlowGraph, type GraphEdge, type GraphNode } from "./flow-graph";

export interface PlanChange {
  id: string;
  description: string;
  /** Asked for, or added by the planner because a requested change needs it. */
  requested: boolean;
  latest?: { decision: Decision; needsHuman: boolean } | undefined;
}

export interface PlanLink {
  from: string;
  to: string;
  reason: "dependency" | "version" | string;
  object: string;
  detail: string;
}

/** The import plan as a graph (I.4 screen 5): an arrow means "imports before", with why. */
export function PlanGraph({
  changes,
  edges,
  height,
}: {
  changes: PlanChange[];
  edges: PlanLink[];
  height?: number;
}) {
  const nodes: GraphNode[] = changes.map((c) => ({
    id: c.id,
    title: c.id,
    subtitle: c.description,
    tone: c.latest?.decision === "BLOCK" ? "block" : c.requested ? "accent" : "neutral",
    extra: (
      <>
        {c.latest ? (
          // The change's own last review, on its own: the release's order can resolve what it blocked on.
          <span className="flex items-center gap-1 text-xs text-ink-subtle">
            last review
            <StatusPill decision={c.latest.decision} needsHuman={c.latest.needsHuman} size="sm" />
          </span>
        ) : null}
        {c.requested ? null : (
          <span className="rounded-sm bg-surface-muted px-1.5 text-xs text-ink-muted">
            added by the planner
          </span>
        )}
      </>
    ),
    describe: `${c.id}, ${c.description}${c.requested ? "" : ", added by the planner"}${c.latest ? `, last review ${c.latest.decision}` : ", not reviewed"}`,
  }));
  const links: GraphEdge[] = edges.map((e) => ({
    from: e.from,
    to: e.to,
    label: e.reason === "dependency" ? "needed by" : "older version",
    dashed: e.reason !== "dependency",
    describe: `${e.from} imports before ${e.to}: ${e.detail}`,
  }));
  return (
    <FlowGraph
      nodes={nodes}
      edges={links}
      height={height}
      label="Import order of the release: an arrow points from a change to one that must import after it"
    />
  );
}
