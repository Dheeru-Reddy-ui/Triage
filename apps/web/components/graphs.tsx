"use client";

import { Skeleton } from "@triage/ui";
import dynamic from "next/dynamic";
import type { ComponentProps, ReactNode } from "react";

/**
 * React Flow and ELK load when a screen shows a graph, not with the app (plan I.5: the app shell
 * stays small). Meanwhile the graph's height is held with a skeleton, so nothing below it moves.
 */
const graphs = () =>
  import("@triage/ui/graph").then((m) => {
    m.configureElk({ workerUrl: "/vendor/elk/elk-worker.min.js" });
    return m;
  });

const loading = () => <Skeleton className="absolute inset-0 rounded-md" label="Loading the graph" />;
const LazyFlowGraph = dynamic(() => graphs().then((m) => m.FlowGraph), { ssr: false, loading });
const LazyPlanGraph = dynamic(() => graphs().then((m) => m.PlanGraph), { ssr: false, loading });

type FlowProps = ComponentProps<typeof import("@triage/ui/graph").FlowGraph>;
type PlanProps = ComponentProps<typeof import("@triage/ui/graph").PlanGraph>;

/** The graphs' own default height (FlowGraph's, which PlanGraph passes on). */
const DEFAULT_HEIGHT = 320;

function Held({ height, children }: { height: number; children: ReactNode }) {
  return (
    <div className="relative" style={{ minHeight: height }}>
      {children}
    </div>
  );
}

export function FlowGraph(props: FlowProps) {
  return (
    <Held height={props.height ?? DEFAULT_HEIGHT}>
      <LazyFlowGraph {...props} />
    </Held>
  );
}

export function PlanGraph(props: PlanProps) {
  return (
    <Held height={props.height ?? DEFAULT_HEIGHT}>
      <LazyPlanGraph {...props} />
    </Held>
  );
}
