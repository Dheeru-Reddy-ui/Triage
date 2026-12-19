import type { StageSpec } from "./types";

export interface Route {
  /** The test system the release passes first (QAS). */
  test: string;
  /** Production. */
  production: string;
}

/**
 * The default stages. A normal release: checks, a review of every transport against production,
 * the import plan, a deploy to the test system and its checks, QA's sign-off and the CAB's approval,
 * then production in its change window. An urgent fix: one approval with a two-hour SLA, production
 * at once (no window, through a freeze), and the CAB's review within 24 hours after. With `policy`,
 * the release policy decides before production: before its window, or before an urgent deploy.
 */
export function defaultStages(
  kind: "normal" | "urgent",
  r: Route,
  opts: { policy?: boolean | undefined } = {},
): StageSpec[] {
  const policy: StageSpec[] = opts.policy
    ? [{ id: `policy-${r.production}`, kind: "policy", system: r.production }]
    : [];
  const head: StageSpec[] = [
    { id: "validate", kind: "validate" },
    { id: "review", kind: "review", target: r.production },
    { id: "plan", kind: "plan", target: r.production },
  ];
  if (kind === "urgent")
    return [
      ...head,
      { id: `simulate-${r.production}`, kind: "simulate", system: r.production },
      { id: "approve-cab", kind: "approval", role: "cab", slaHours: 2, escalateTo: "admin" },
      ...policy,
      { id: `deploy-${r.production}`, kind: "deploy", system: r.production },
      { id: `verify-${r.production}`, kind: "verify", system: r.production },
      { id: "post-review", kind: "post_review", role: "cab", withinHours: 24, escalateTo: "admin" },
    ];
  return [
    ...head,
    { id: `simulate-${r.test}`, kind: "simulate", system: r.test },
    { id: `deploy-${r.test}`, kind: "deploy", system: r.test },
    { id: `verify-${r.test}`, kind: "verify", system: r.test },
    { id: "approve-qa", kind: "approval", role: "qa", slaHours: 24, escalateTo: "release_manager" },
    { id: "approve-cab", kind: "approval", role: "cab", slaHours: 48, escalateTo: "admin" },
    { id: `simulate-${r.production}`, kind: "simulate", system: r.production },
    ...policy,
    { id: `window-${r.production}`, kind: "window", system: r.production },
    { id: `deploy-${r.production}`, kind: "deploy", system: r.production },
    { id: `verify-${r.production}`, kind: "verify", system: r.production },
  ];
}

/** Problems with a configured stage list; empty when it can run. */
export function checkStages(stages: StageSpec[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const s of stages) {
    if (ids.has(s.id)) problems.push(`stage id ${s.id} appears twice`);
    ids.add(s.id);
  }
  const deployed = new Set<string>();
  for (const s of stages) {
    if (s.kind === "deploy") deployed.add(s.system);
    if (s.kind === "verify" && !deployed.has(s.system))
      problems.push(`${s.id} checks ${s.system} before any deploy to it`);
    if (s.kind === "policy" && deployed.has(s.system))
      problems.push(`${s.id} decides on ${s.system} after the release is deployed there`);
    if (s.kind === "approval" && !(s.slaHours > 0)) problems.push(`${s.id} needs an SLA above 0 hours`);
    if (s.kind === "post_review" && !(s.withinHours > 0))
      problems.push(`${s.id} needs a deadline above 0 hours`);
  }
  if (!stages.some((s) => s.kind === "deploy")) problems.push("no stage deploys anything");
  return problems;
}
