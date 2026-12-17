"use client";

import { type Edge, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import "./flow.css";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { SkeletonLines } from "../components/states";
import { cn } from "../lib/cn";
import { layout } from "./elk";

/**
 * A small directed graph (I.5: React Flow, laid out by ELK): the release plan's import order and the
 * landscape's transport routes. Read-only. The same facts are in a list for screen readers, since a
 * canvas of boxes says nothing to them.
 */

export interface GraphNode {
  id: string;
  title: string;
  subtitle?: string | undefined;
  /** Badges or pills under the title. */
  extra?: ReactNode;
  tone?: "neutral" | "pass" | "warn" | "block" | "accent";
  /** A short sentence for the screen-reader list. */
  describe?: string | undefined;
}

export interface GraphEdge {
  from: string;
  to: string;
  label?: string | undefined;
  /** A sentence for the screen-reader list: "K4DK900224 goes first: …". */
  describe?: string | undefined;
  dashed?: boolean;
}

const TONE = {
  neutral: "border-border",
  pass: "border-pass",
  warn: "border-warn",
  block: "border-block",
  accent: "border-accent",
} as const;

type BoxData = GraphNode & Record<string, unknown>;

function Box({ data }: NodeProps<Node<BoxData>>) {
  return (
    <div
      className={cn(
        "flex w-[220px] flex-col gap-1 rounded-md border-2 bg-surface px-3 py-2 text-left shadow-sm",
        TONE[data.tone ?? "neutral"],
      )}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-ink-subtle" />
      <span className="truncate font-mono text-xs font-semibold text-ink">{data.title}</span>
      {data.subtitle ? <span className="line-clamp-2 text-xs text-ink-muted">{data.subtitle}</span> : null}
      {data.extra ? <span className="flex flex-wrap gap-1">{data.extra}</span> : null}
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-ink-subtle" />
    </div>
  );
}

const nodeTypes = { box: Box };
const SIZE = { width: 220, height: 92 };

export function FlowGraph({
  nodes,
  edges,
  label,
  height = 320,
  direction = "RIGHT",
  className,
}: {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** What the graph shows, for assistive technology. */
  label: string;
  height?: number;
  direction?: "RIGHT" | "DOWN";
  className?: string;
}) {
  const [positions, setPositions] = useState<Map<string, { x: number; y: number }>>();
  const [failed, setFailed] = useState<string>();
  const key = useMemo(
    () => JSON.stringify([nodes.map((n) => n.id), edges.map((e) => [e.from, e.to]), direction]),
    [nodes, edges, direction],
  );

  // The layout reruns when the graph's shape changes (`key`), not on every new array of the same graph.
  const latest = useRef({ nodes, edges, direction });
  latest.current = { nodes, edges, direction };
  useEffect(() => {
    void key;
    const { nodes, edges, direction } = latest.current;
    let live = true;
    const ids = new Set(nodes.map((n) => n.id));
    layout(
      nodes.map((n) => ({ id: n.id, ...SIZE })),
      edges
        .filter((e) => ids.has(e.from) && ids.has(e.to))
        .map((e, i) => ({ id: `e${i}`, source: e.from, target: e.to })),
      direction,
    )
      .then((pos) => {
        if (live) setPositions(new Map(pos.map((p) => [p.id, { x: p.x, y: p.y }])));
      })
      .catch((e: unknown) => {
        if (live) setFailed(e instanceof Error ? e.message : "layout failed");
      });
    return () => {
      live = false;
    };
  }, [key]);

  const flowNodes: Node<BoxData>[] = useMemo(
    () =>
      nodes.map((n, i) => ({
        id: n.id,
        type: "box",
        position: positions?.get(n.id) ?? { x: i * 260, y: 0 },
        data: n as BoxData,
        draggable: false,
        connectable: false,
        selectable: false,
      })),
    [nodes, positions],
  );
  const flowEdges: Edge[] = useMemo(
    () =>
      edges.map((e, i) => ({
        id: `e${i}`,
        source: e.from,
        target: e.to,
        label: e.label,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
        style: { strokeWidth: 1.5, ...(e.dashed ? { strokeDasharray: "4 3" } : {}) },
        labelStyle: { fontSize: 11 },
      })),
    [edges],
  );

  return (
    <figure className={cn("flex flex-col gap-2", className)}>
      <div
        className="tr-flow overflow-hidden rounded-md border border-border bg-canvas"
        style={{ height }}
        aria-hidden="true"
      >
        {failed ? (
          <p className="p-4 text-sm text-ink-muted">
            The graph couldn't be laid out ({failed}); the list below has the same facts.
          </p>
        ) : positions ? (
          <ReactFlow
            nodes={flowNodes}
            edges={flowEdges}
            nodeTypes={nodeTypes}
            fitView
            // React Flow 13 reads a bare number as pixels.
            fitViewOptions={{ padding: "24px" }}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            zoomOnScroll={false}
            panOnScroll={false}
            preventScrolling={false}
            proOptions={{ hideAttribution: true }}
            minZoom={0.3}
          />
        ) : (
          <div className="p-4">
            <SkeletonLines lines={3} label="Laying out the graph" />
          </div>
        )}
      </div>
      <figcaption className="sr-only">
        {label}.
        <ul>
          {nodes.map((n) => (
            <li key={n.id}>{n.describe ?? `${n.title}${n.subtitle ? `: ${n.subtitle}` : ""}`}</li>
          ))}
          {edges.map((e, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: an edge is its position in the list
            <li key={`edge-${i}`}>
              {e.describe ?? `${e.from} before ${e.to}${e.label ? `: ${e.label}` : ""}`}
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}
