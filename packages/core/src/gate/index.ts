import { CHECKS } from "../checks";
import { isIntegrationChange, reviewIntegration } from "../integration";
import { decide } from "../model/decision";
import { LandscapeIndex } from "../model/landscape";
import type { Finding, GateCheckId, GateResult, ImportRc, Landscape, ReviewRequest } from "../model/types";
import { GateContext } from "./context";

export interface GateOptions {
  /** Run only these checks (all 14 by default). */
  only?: readonly GateCheckId[];
}

const SEVERITY_ORDER = { BLOCK: 0, WARN: 1, INFO: 2 } as const;

/**
 * Predicted tp return code of importing the change into the target:
 *  12  import cannot run: the transport is not released, or the release level differs
 *   8  activation or generation errors: syntax errors, missing dependencies, DDIC blocks, deleted objects still used
 *   4  imported with warnings: data loss, older versions over newer ones, SAP objects modified, higher SP
 *   0  clean
 */
export function predictRc(findings: readonly Finding[]): ImportRc {
  const has = (checks: readonly string[], sev: "BLOCK" | "WARN" | "ANY") =>
    findings.some(
      (f) => checks.includes(f.check) && (sev === "ANY" ? f.severity !== "INFO" : f.severity === sev),
    );
  if (has(["incomplete_tasks"], "BLOCK") || has(["component_level"], "BLOCK")) return 12;
  if (has(["syntax_target", "missing_dependency", "ddic_consistency", "deleted_referenced"], "BLOCK"))
    return 8;
  if (
    has(
      [
        "ddic_consistency",
        "component_level",
        "critical_object",
        "sequence",
        "downgrade",
        "deleted_referenced",
      ],
      "ANY",
    )
  )
    return 4;
  return 0;
}

/** A crashed check must never let a change through: it becomes a BLOCK finding. */
function crashed(id: GateCheckId, err: unknown): Finding {
  const msg = err instanceof Error ? err.message : String(err);
  return {
    check: id,
    severity: "BLOCK",
    message: `The ${id} check failed and the gate fails closed: ${msg}`,
    fingerprint: `${id}|internal_error`,
  };
}

/**
 * Runs the 14 deterministic checks of gate policy v1 for one change against one target. An iFlow
 * package or an MTA goes to the integration review instead (the CPI rules, the MTA and contract diffs).
 */
export function runGate(
  landscape: Landscape | LandscapeIndex,
  request: ReviewRequest,
  options: GateOptions = {},
): GateResult {
  if (!options.only) {
    const l = landscape instanceof LandscapeIndex ? landscape.landscape : landscape;
    const change = l.transports.find((t) => t.id === request.change);
    if (change && isIntegrationChange(change)) return reviewIntegration(l, request);
  }
  const started = Date.now();
  const ctx = new GateContext(landscape, request);
  const findings: Finding[] = [];
  for (const check of CHECKS) {
    if (options.only && !options.only.includes(check.id)) continue;
    let produced: Finding[];
    try {
      produced = check.run(ctx);
    } catch (err) {
      produced = [crashed(check.id, err)];
    }
    ctx.prior.push(...produced);
    findings.push(...produced);
  }
  findings.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      CHECKS.findIndex((c) => c.id === a.check) - CHECKS.findIndex((c) => c.id === b.check) ||
      (a.object ?? "").localeCompare(b.object ?? "") ||
      (a.line ?? 0) - (b.line ?? 0),
  );
  return {
    policy: "v1",
    change: request.change,
    target: request.target,
    decision: decide(findings),
    findings,
    rc: predictRc(findings),
    plannedOrder: ctx.plannedOrder,
    stats: { objectsChecked: ctx.after.size, durationMs: Date.now() - started },
  };
}

export { GateContext, plannedOrder, warmTarget } from "./context";
