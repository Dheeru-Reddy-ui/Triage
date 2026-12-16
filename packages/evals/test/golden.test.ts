import { describe, expect, it } from "vitest";
import { type Engine, evaluateCase, type Prediction, rulesEngine } from "../src/run/gate-eval";
import { loadSet } from "../src/run/sets";

/**
 * The golden set G as a regression suite: every case must pass exactly as `pnpm evals run --set G`
 * scores it, and the full engine output (messages and fingerprints included) is pinned by a snapshot,
 * so a change in wording, line or reference shows up in review. This suite is also what StrykerJS
 * mutates the gate checks against (packages/core/stryker.config.json).
 */

const { scenarios } = loadSet("G");

function snapshotOf(p: Prediction) {
  return {
    decision: p.decision,
    rc: p.rc,
    order: p.order,
    cycle: p.cycle,
    findings: p.findings.map((f) => {
      // The rules engine returns core findings; the prediction type keeps only what scoring reads.
      const full = f as { message?: string; fingerprint?: string; preExisting?: boolean };
      return [
        f.severity,
        f.check,
        f.rule ?? "",
        f.object ?? "",
        f.line ?? "",
        f.ref ?? "",
        full.message ?? "",
        full.fingerprint ?? "",
        full.preExisting ? "pre-existing" : "",
      ].join(" | ");
    }),
  };
}

describe("golden set G", () => {
  it("holds at least 150 gate cases and the planner cases", () => {
    expect(scenarios.filter((s) => s.module === "gate").length).toBeGreaterThanOrEqual(150);
    expect(scenarios.filter((s) => s.module === "planner").length).toBeGreaterThanOrEqual(18);
  });

  for (const s of scenarios) {
    it(`${s.id}: ${s.title}`, () => {
      let prediction: Prediction | undefined;
      const recording: Engine = (x) => {
        prediction = rulesEngine(x);
        return prediction;
      };
      const r = evaluateCase(s, recording);
      expect(r.error).toBeUndefined();
      expect({
        decision: r.predicted,
        missing: r.missing,
        forbidden: r.forbidden,
        rc: r.rcExpected === undefined ? undefined : r.rcPredicted,
        orderOk: r.orderOk ?? true,
        cycleOk: r.cycleOk ?? true,
      }).toEqual({
        decision: r.expected,
        missing: [],
        forbidden: [],
        rc: r.rcExpected,
        orderOk: true,
        cycleOk: true,
      });
      expect(snapshotOf(prediction as Prediction)).toMatchSnapshot();
    });
  }
});
