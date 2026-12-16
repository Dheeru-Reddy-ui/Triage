import {
  type ActiveMap,
  applyChange,
  type ChangeSet,
  type GateResult,
  type Landscape,
  LandscapeIndex,
  type ReviewRequest,
  runGate,
  type SystemInfo,
  sourceOf,
} from "@triage/core";

/** Everything a review reads: the change, the target before and after it, and the gate's result. */
export interface ReviewContext {
  index: LandscapeIndex;
  request: ReviewRequest;
  gate: GateResult;
  change: ChangeSet;
  target: SystemInfo;
  /** Active versions in the target before the change. */
  before: ActiveMap;
  /** Active versions in the target once the change is imported. */
  after: ActiveMap;
  /** Source lines of each object as the change ships it: the version under review. */
  reviewed: Map<string, string[]>;
}

export function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}

export function reviewContext(
  landscape: Landscape | LandscapeIndex,
  request: ReviewRequest,
  gate?: GateResult,
): ReviewContext {
  const index = landscape instanceof LandscapeIndex ? landscape : new LandscapeIndex(landscape);
  const change = index.transport(request.change);
  const before = index.active(request.target);
  const reviewed = new Map<string, string[]>();
  for (const item of change.items) {
    if (item.op !== "modify") continue;
    const source = sourceOf(index.version(item.key, item.v));
    if (source !== undefined) reviewed.set(item.key, splitLines(source));
  }
  return {
    index,
    request,
    gate: gate ?? runGate(index, request),
    change,
    target: index.system(request.target),
    before,
    after: applyChange(before, change),
    reviewed,
  };
}
