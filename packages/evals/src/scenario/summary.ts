import type { ResolvedScenario } from "./load";

export interface SetSummary {
  total: number;
  byDecision: Record<string, number>;
  byClass: Record<string, number>;
  byModule: Record<string, number>;
  byTargetRole: Record<string, number>;
}

/** Counts per decision, class, module and target role. Contains no scenario content. */
export function summarize(scenarios: ResolvedScenario[]): SetSummary {
  const inc = (m: Record<string, number>, k: string) => {
    m[k] = (m[k] ?? 0) + 1;
  };
  const out: SetSummary = {
    total: scenarios.length,
    byDecision: {},
    byClass: {},
    byModule: {},
    byTargetRole: {},
  };
  for (const s of scenarios) {
    inc(out.byDecision, s.expected.decision);
    inc(out.byClass, s.class ?? "(none)");
    inc(out.byModule, s.module);
    const role = s.landscape.systems.find((x) => x.sid === s.review.target)?.role ?? "?";
    inc(out.byTargetRole, role);
  }
  for (const m of [out.byDecision, out.byClass, out.byModule, out.byTargetRole]) {
    const sorted = Object.fromEntries(Object.entries(m).sort(([a], [b]) => a.localeCompare(b)));
    for (const k of Object.keys(m)) delete m[k];
    Object.assign(m, sorted);
  }
  return out;
}
