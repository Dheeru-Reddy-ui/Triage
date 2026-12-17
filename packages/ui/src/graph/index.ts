/**
 * The graphs (React Flow with ELK), as their own entry point: `@triage/ui/graph`. They are the
 * heaviest part of the kit, so the app loads them on demand (plan I.5) and the main entry point
 * never pulls them in.
 */
export { configureElk } from "./elk";
export { FlowGraph, type GraphEdge, type GraphNode } from "./flow-graph";
export { type PlanChange, PlanGraph, type PlanLink } from "./plan-graph";
