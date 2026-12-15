import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Landscape, ObjectVersion } from "../src/model/types";
import type { ImportPlan } from "../src/planner/plan";
import { planImports } from "../src/planner/plan";
import { simulateImports } from "../src/planner/simulate";
import { landscape, mod, obj, staticClass, tr } from "./support/build";

/**
 * Property tests for planner v2 (docs/planner-policy.md), against an oracle written without the
 * planner's graph code. Each generated landscape has up to six transports; transport i ships a new
 * class ZCL_Gi whose method calls the methods of the classes it depends on (cycles included), may
 * carry a version of one shared object, and may already be imported into the target.
 */

const RUNS = 10_000;
const SIM_RUNS = 300;
const SHARED = "DTEL:ZSD_SHARED";

interface Spec {
  n: number;
  /** deps[i] = transports whose classes transport i's class calls. */
  deps: number[][];
  /** Export rank of each transport. */
  rank: number[];
  imported: boolean[];
  /** Version of the shared object a transport carries, or 0. Distinct when not 0. */
  shared: number[];
  /** The bundle as listed, and the same bundle listed another way. */
  bundle: number[];
  reordered: number[];
  change: number;
}

const id = (i: number) => `K4DK90090${i}`;

const specArb: fc.Arbitrary<Spec> = fc.integer({ min: 1, max: 6 }).chain((n) => {
  const all = Array.from({ length: n }, (_, i) => i);
  return fc
    .record({
      deps: fc.array(fc.array(fc.integer({ min: 0, max: 3 }), { minLength: n, maxLength: n }), {
        minLength: n,
        maxLength: n,
      }),
      rank: fc.shuffledSubarray(all, { minLength: n, maxLength: n }),
      imported: fc.array(fc.integer({ min: 0, max: 4 }), { minLength: n, maxLength: n }),
      sharedPick: fc.array(fc.boolean(), { minLength: n, maxLength: n }),
      sharedOrder: fc.shuffledSubarray(all, { minLength: n, maxLength: n }),
      bundle: fc.shuffledSubarray(all, { minLength: 0, maxLength: n }),
      change: fc.integer({ min: 0, max: n - 1 }),
      seed: fc.integer(),
    })
    .map((r) => {
      const deps = r.deps.map((row, i) => row.flatMap((d, j) => (d === 0 && j !== i ? [j] : [])));
      const shared = r.sharedPick.map((pick, i) => (pick ? 2 + (r.sharedOrder[i] as number) : 0));
      // The same bundle, rotated by a seed: another listing of the same set.
      const k = r.bundle.length > 0 ? Math.abs(r.seed) % r.bundle.length : 0;
      const reordered = [...r.bundle.slice(k), ...r.bundle.slice(0, k)].reverse();
      return {
        n,
        deps,
        rank: r.rank,
        imported: r.imported.map((x) => x === 0),
        shared,
        bundle: r.bundle,
        reordered,
        change: r.change,
      };
    });
});

function build(spec: Spec): Landscape {
  const all = Array.from({ length: spec.n }, (_, i) => i);
  const sharedVersions: ObjectVersion[] = [{ v: 1, ddic: { kind: "dataElement", type: "CHAR", length: 1 } }];
  for (const i of all) {
    const v = spec.shared[i] as number;
    if (v > 0)
      sharedVersions.push({ v, transport: id(i), ddic: { kind: "dataElement", type: "CHAR", length: v } });
  }
  sharedVersions.sort((a, b) => a.v - b.v);
  return landscape(
    [
      ...all.map((i) =>
        obj(`CLAS:ZCL_G${i}`, [
          {
            v: 1,
            transport: id(i),
            source: staticClass(
              `ZCL_G${i}`,
              [`m${i}`],
              (spec.deps[i] ?? []).map((j) => `zcl_g${j}=>m${j}`),
            ),
          },
        ]),
      ),
      obj(SHARED, sharedVersions),
    ],
    all.map((i) => {
      const day = 10 + (spec.rank[i] as number);
      const items = [mod(`CLAS:ZCL_G${i}`, 1)];
      if ((spec.shared[i] as number) > 0) items.push(mod(SHARED, spec.shared[i] as number));
      return tr(id(i), items, {
        exportedAt: `2026-11-${day}T09:00:00Z`,
        imported: spec.imported[i] ? { K4Q: { rc: 0 }, K4P: { rc: 0 } } : {},
      });
    }),
  );
}

interface Oracle {
  proposed: number[];
  closure: Set<number>;
  added: Set<number>;
  alreadyImported: number[];
  /** Ground-truth edges between transports of the closure: provider -> consumer, older -> newer. */
  edges: Array<[number, number]>;
  /** The older -> newer subset. */
  versionEdges: Array<[number, number]>;
  downgrades: Set<number>;
}

function oracle(spec: Spec, bundle: number[]): Oracle {
  const proposed = [...new Set([...bundle, spec.change])];
  const isImported = (i: number) => spec.imported[i] === true;
  const pending = proposed.filter((i) => !isImported(i));
  const closure = new Set(pending);
  const stack = [...pending];
  while (stack.length > 0) {
    const i = stack.pop() as number;
    for (const j of spec.deps[i] ?? []) {
      if (!isImported(j) && !closure.has(j)) {
        closure.add(j);
        stack.push(j);
      }
    }
  }
  const edges: Array<[number, number]> = [];
  for (const i of closure) for (const j of spec.deps[i] ?? []) if (closure.has(j)) edges.push([j, i]);
  const carriers = [...closure]
    .filter((i) => (spec.shared[i] as number) > 0)
    .sort((a, b) => (spec.shared[a] as number) - (spec.shared[b] as number));
  const versionEdges: Array<[number, number]> = [];
  for (let k = 1; k < carriers.length; k++)
    versionEdges.push([carriers[k - 1] as number, carriers[k] as number]);
  edges.push(...versionEdges);
  // The shared object's version in the target: the last imported carrier by export time, else 1.
  const importedCarriers = Array.from({ length: spec.n }, (_, i) => i)
    .filter((i) => isImported(i) && (spec.shared[i] as number) > 0)
    .sort((a, b) => (spec.rank[a] as number) - (spec.rank[b] as number));
  const last = importedCarriers.at(-1);
  const active = last === undefined ? 1 : (spec.shared[last] as number);
  const downgrades = new Set(
    [...closure].filter((i) => (spec.shared[i] as number) > 0 && (spec.shared[i] as number) < active),
  );
  return {
    proposed,
    closure,
    added: new Set([...closure].filter((i) => !proposed.includes(i))),
    alreadyImported: proposed.filter(isImported),
    edges,
    versionEdges,
    downgrades,
  };
}

const ids = (xs: Iterable<number>) => [...xs].map(id).sort();

function reachable(from: number, edges: Array<[number, number]>): Set<number> {
  const seen = new Set([from]);
  const stack = [from];
  while (stack.length > 0) {
    const x = stack.pop() as number;
    for (const [a, b] of edges) {
      if (a === x && !seen.has(b)) {
        seen.add(b);
        stack.push(b);
      }
    }
  }
  return seen;
}

function checkAgainstOracle(spec: Spec, bundle: number[], plan: ImportPlan): void {
  const o = oracle(spec, bundle);
  const num = (s: string) => Number(s.slice(-1));
  // Nothing missing, nothing extra, nothing twice: the order is the smallest safe bundle.
  expect([...plan.order].sort()).toEqual(ids(o.closure));
  expect(new Set(plan.order).size).toBe(plan.order.length);
  expect(plan.added.map((a) => a.transport).sort()).toEqual(ids(o.added));
  expect(plan.alreadyImported).toEqual(o.alreadyImported.map(id));
  expect(plan.steps.flat()).toEqual(plan.order);
  // Every edge is respected: a provider or older version is in an earlier step, or in the same one.
  const step = new Map<number, number>();
  plan.steps.forEach((s, k) => {
    for (const t of s) step.set(num(t), k);
  });
  for (const [a, b] of o.edges) expect(step.get(a) as number).toBeLessThanOrEqual(step.get(b) as number);
  // Versions go up even inside one run: tp imports a run in order and the last carrier wins.
  const at = (i: number) => plan.order.indexOf(id(i));
  for (const [a, b] of o.versionEdges) expect(at(a)).toBeLessThan(at(b));
  // A step of several transports is a real cycle: each reaches every other.
  for (const s of plan.steps) {
    if (s.length < 2) continue;
    for (const t of s) {
      const r = reachable(num(t), o.edges);
      for (const u of s) expect(r.has(num(u))).toBe(true);
    }
  }
  expect(plan.cycles).toEqual(plan.steps.filter((s) => s.length > 1));
  // Blockers are exactly the downgrades; every dependency is satisfiable here.
  expect(plan.blockers.map((b) => `${b.reason} ${b.transport}`).sort()).toEqual(
    ids(o.downgrades).map((t) => `downgrade ${t}`),
  );
  // Moves are exactly the edges that go against the listing, outside cycles.
  const pos = new Map(o.proposed.map((i, k) => [i, k]));
  const expectedMoves = new Set(
    o.edges
      .filter(
        ([a, b]) =>
          pos.has(a) &&
          pos.has(b) &&
          (pos.get(a) as number) > (pos.get(b) as number) &&
          step.get(a) !== step.get(b),
      )
      .map(([a, b]) => `${id(a)}>${id(b)}`),
  );
  expect(new Set(plan.moved.map((m) => `${m.transport}>${m.ahead}`))).toEqual(expectedMoves);
  const decision =
    plan.blockers.length > 0
      ? "BLOCK"
      : plan.cycles.length > 0 || plan.added.length > 0 || plan.moved.length > 0
        ? "WARN"
        : "PASS";
  expect(plan.decision).toBe(decision);
}

const canonical = (p: ImportPlan) => ({
  order: p.order,
  steps: p.steps,
  cycles: p.cycles,
  edges: p.edges,
  added: p.added,
  blockers: p.blockers,
  alreadyImported: [...p.alreadyImported].sort(),
});

describe("planner properties", () => {
  it(`matches the oracle, is deterministic and ignores how the bundle is listed (${RUNS.toLocaleString("en-US")} landscapes)`, () => {
    // How often each outcome occurs, so a generator that stops reaching one fails the test.
    const seen = { cycle: 0, added: 0, moved: 0, block: 0, pass: 0, alreadyImported: 0 };
    fc.assert(
      fc.property(specArb, (spec) => {
        const L = build(spec);
        const req = { target: "K4P", change: id(spec.change), bundle: spec.bundle.map(id) };
        const plan = planImports(L, req);
        seen.cycle += plan.cycles.length > 0 ? 1 : 0;
        seen.added += plan.added.length > 0 ? 1 : 0;
        seen.moved += plan.moved.length > 0 ? 1 : 0;
        seen.block += plan.decision === "BLOCK" ? 1 : 0;
        seen.pass += plan.decision === "PASS" ? 1 : 0;
        seen.alreadyImported += plan.alreadyImported.length > 0 ? 1 : 0;
        checkAgainstOracle(spec, spec.bundle, plan);
        expect(planImports(L, req)).toEqual(plan);
        const other = planImports(L, { ...req, bundle: spec.reordered.map(id) });
        expect(canonical(other)).toEqual(canonical(plan));
      }),
      { numRuns: RUNS, seed: 20261215 },
    );
    for (const [outcome, n] of Object.entries(seen)) expect(n, outcome).toBeGreaterThanOrEqual(RUNS / 50);
  }, 600_000);

  it(`imports every unblocked plan with RC 0, step by step (${SIM_RUNS} landscapes)`, () => {
    fc.assert(
      fc.property(specArb, (spec) => {
        const L = build(spec);
        const plan = planImports(L, { target: "K4P", change: id(spec.change), bundle: spec.bundle.map(id) });
        fc.pre(plan.blockers.length === 0);
        const sim = simulateImports(L, { steps: plan.steps, systems: ["K4P"] });
        expect(sim.systems[0]?.imports.map((i) => [i.transport, i.status, i.rc])).toEqual(
          plan.order.map((t) => [t, "imported", 0]),
        );
      }),
      { numRuns: SIM_RUNS, seed: 20261216 },
    );
  }, 600_000);
});
