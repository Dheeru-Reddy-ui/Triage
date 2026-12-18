import { runGate } from "../gate";
import { applyChange, LandscapeIndex } from "../model/landscape";
import type { Decision, GateResult, ImportRc, Landscape, SystemState } from "../model/types";
import { runSteps, runStepsAsync, type StepOptions, type Steps } from "./steps";

/**
 * Simulator v2 (planner policy v1, docs/planner-policy.md): imports transports run by run into each
 * system of a route, reviewing each against the state the simulation has left so far. Predicts the
 * return code of every import, records a restore point before each, and compares what-if variants.
 *
 * A run with several transports (a planner step, usually a cycle) imports them together, as tp does
 * within one import: each is reviewed against the system with the other members already in it, and
 * all are applied at once, in run order. Objects a member carries are reviewed against the state the
 * members before it leave: a later member's version of the same object replaces it only after.
 */

export interface SimulationRequest {
  /** Transports in import order, one import run each. */
  order?: string[] | undefined;
  /** Import runs in order, as the planner's `steps`. Takes precedence over `order`. */
  steps?: string[][] | undefined;
  /** Systems in route order. Default: every QAS system, then every PRD system, in landscape order. */
  systems?: string[] | undefined;
  /** What-if: transports left out. */
  skip?: string[] | undefined;
  /** What-if: component levels per system (an upgrade), merged over the landscape's. */
  components?: Record<string, Record<string, string>> | undefined;
  /**
   * Per system, transports it already has that the landscape's import history doesn't record
   * (TRiage's own deploys), in the order they arrived. They are applied before the first run without
   * a review: they were reviewed when they were deployed. Only `steps` are reviewed and reported.
   */
  applied?: Record<string, readonly string[]> | undefined;
}

export interface RestorePoint {
  /** `<system>:<transport>`. */
  id: string;
  system: string;
  transport: string;
  /** Active version of each object before and after the import; null when it did not / does not exist. */
  objects: Array<{ key: string; before: number | null; after: number | null }>;
  /** Customizing keys the import writes, with their values before (null when the key was new). */
  customizing: Array<{ table: string; key: string; before: Record<string, string> | null }>;
}

export type ImportStatus = "imported" | "already_imported" | "skipped" | "failed";

export interface SimulatedImport {
  transport: string;
  system: string;
  /** Index of the import run in the request. */
  run: number;
  /** `failed` is an RC 12 import: nothing changes in the system. */
  status: ImportStatus;
  rc: ImportRc | null;
  decision: Decision | null;
  blockers: Array<{ check: string; object?: string | undefined; line?: number | undefined; message: string }>;
  warnings: number;
  restorePoint?: RestorePoint | undefined;
}

export interface SystemRun {
  system: string;
  imports: SimulatedImport[];
  maxRc: ImportRc;
}

export interface Simulation {
  order: string[];
  steps: string[][];
  systems: SystemRun[];
  maxRc: ImportRc;
}

/** Default route: QAS systems, then PRD systems, in landscape order. */
export function defaultRoute(landscape: Landscape): string[] {
  return [
    ...landscape.systems.filter((s) => s.role === "QAS").map((s) => s.sid),
    ...landscape.systems.filter((s) => s.role === "PRD").map((s) => s.sid),
  ];
}

function withComponents(L: Landscape, components: Record<string, Record<string, string>>): Landscape {
  return {
    ...L,
    systems: L.systems.map((s) =>
      components[s.sid] ? { ...s, components: { ...s.components, ...components[s.sid] } } : s,
    ),
  };
}

/** What a run member carries: object keys and customizing keys (`table|key`). */
interface Carried {
  keys: Set<string>;
  customizing: Set<string>;
}

function carriedBy(idx: LandscapeIndex, id: string): Carried {
  const t = idx.transport(id);
  return {
    keys: new Set(t.items.map((i) => i.key)),
    customizing: new Set(t.customizing.map((c) => `${c.table}|${c.key}`)),
  };
}

/**
 * The landscape after importing one transport into one system: an explicit state, the transport
 * marked imported. `except`: objects and customizing keys left as they are.
 */
function withImport(
  L: Landscape,
  idx: LandscapeIndex,
  sid: string,
  id: string,
  rc: ImportRc,
  seq: number,
  except?: Carried,
): Landscape {
  const t = idx.transport(id);
  const items = except ? t.items.filter((i) => !except.keys.has(i.key)) : t.items;
  const entries = except
    ? t.customizing.filter((c) => !except.customizing.has(`${c.table}|${c.key}`))
    : t.customizing;
  const next = applyChange(idx.active(sid), { ...t, items });
  const prev: SystemState | undefined = L.state[sid];
  const objects: Record<string, number> = {};
  for (const o of L.objects) objects[o.key] = next.get(o.key) ?? 0;
  const written = new Set(entries.map((c) => `${c.table}|${c.key}`));
  const customizing = [
    ...(prev?.customizing ?? []).filter((c) => !written.has(`${c.table}|${c.key}`)),
    ...entries.map((c) => ({ ...c, direct: false, transport: id })),
  ];
  // After every real import; the explicit state below decides what is active anyway.
  const at = new Date(Date.UTC(9999, 11, 31) + seq * 1000).toISOString();
  return {
    ...L,
    transports: L.transports.map((x) =>
      x.id === id ? { ...x, imported: { ...x.imported, [sid]: { rc, at } } } : x,
    ),
    state: { ...L.state, [sid]: { objects, customizing } },
  };
}

function restorePoint(idx: LandscapeIndex, sid: string, id: string, L: Landscape): RestorePoint {
  const t = idx.transport(id);
  const before = idx.active(sid);
  const current = L.state[sid]?.customizing ?? [];
  return {
    id: `${sid}:${id}`,
    system: sid,
    transport: id,
    objects: t.items.map((i) => ({
      key: i.key,
      before: before.get(i.key) ?? null,
      after: i.op === "delete" ? null : (i.v ?? null),
    })),
    customizing: t.customizing.map((c) => ({
      table: c.table,
      key: c.key,
      before: current.find((x) => x.table === c.table && x.key === c.key)?.values ?? null,
    })),
  };
}

const maxRc = (rcs: Array<ImportRc | null>): ImportRc =>
  rcs.reduce<ImportRc>((m, r) => (r !== null && r > m ? r : m), 0);

function summary(gate: GateResult) {
  return {
    rc: gate.rc,
    decision: gate.decision,
    blockers: gate.findings
      .filter((f) => f.severity === "BLOCK")
      .map((f) => ({ check: f.check, object: f.object, line: f.line, message: f.message })),
    warnings: gate.findings.filter((f) => f.severity === "WARN").length,
  };
}

function stepsOf(req: SimulationRequest): string[][] {
  if (req.steps) return req.steps.map((s) => [...s]);
  if (req.order) return req.order.map((id) => [id]);
  throw new Error("a simulation needs an order or steps");
}

/**
 * The simulation, one review at a time: it yields after each gate review, so the async driver can let
 * a server answer other requests in between. A review of real code can take a second.
 */
function* simulation(landscape: Landscape, req: SimulationRequest): Steps<Simulation> {
  const base = req.components ? withComponents(landscape, req.components) : landscape;
  const steps = stepsOf(req);
  const systems = req.systems ?? defaultRoute(base);
  const skip = new Set(req.skip ?? []);
  const runs: SystemRun[] = [];
  for (const sid of systems) {
    let L = base;
    let idx = new LandscapeIndex(L);
    idx.system(sid);
    let seq = 0;
    for (const id of req.applied?.[sid] ?? []) {
      idx.transport(id);
      if (skip.has(id) || idx.isImported(id, sid)) continue;
      L = withImport(L, idx, sid, id, 0, seq++);
      idx = new LandscapeIndex(L);
    }
    const imports: SimulatedImport[] = [];
    for (let run = 0; run < steps.length; run++) {
      const step = steps[run] as string[];
      const results = new Map<string, SimulatedImport>();
      const empty = (id: string) => ({
        transport: id,
        system: sid,
        run,
        rc: null,
        decision: null,
        blockers: [],
        warnings: 0,
      });
      const pending: string[] = [];
      for (const id of step) {
        idx.transport(id);
        if (skip.has(id)) results.set(id, { ...empty(id), status: "skipped" });
        else if (idx.isImported(id, sid)) results.set(id, { ...empty(id), status: "already_imported" });
        else pending.push(id);
      }
      const rest = steps
        .slice(run + 1)
        .flat()
        .filter((x) => !skip.has(x) && !idx.isImported(x, sid));
      // Review each member against the system with the run's other members already in it; the
      // members after it do not replace what it carries yet.
      const reviews: Array<{ id: string; gate: GateResult }> = [];
      for (const [k, id] of pending.entries()) {
        const own = carriedBy(idx, id);
        let Lx = L;
        let ix = idx;
        pending.forEach((other, j) => {
          if (other === id) return;
          Lx = withImport(Lx, ix, sid, other, 0, seq, j > k ? own : undefined);
          ix = new LandscapeIndex(Lx);
        });
        // The change is imported now, ahead of the rest of the order.
        reviews.push({ id, gate: runGate(ix, { change: id, target: sid, pipeline: [id, ...rest] }) });
        yield;
      }
      const before = { L, idx };
      for (const { id, gate } of reviews) {
        if (gate.rc === 12) {
          results.set(id, { ...empty(id), status: "failed", ...summary(gate) });
          continue;
        }
        const point = restorePoint(before.idx, sid, id, before.L);
        L = withImport(L, idx, sid, id, gate.rc, seq++);
        idx = new LandscapeIndex(L);
        results.set(id, { ...empty(id), status: "imported", ...summary(gate), restorePoint: point });
      }
      for (const id of step) imports.push(results.get(id) as SimulatedImport);
    }
    runs.push({ system: sid, imports, maxRc: maxRc(imports.map((x) => x.rc)) });
  }
  return { order: steps.flat(), steps, systems: runs, maxRc: maxRc(runs.map((r) => r.maxRc)) };
}

export function simulateImports(landscape: Landscape, req: SimulationRequest): Simulation {
  return runSteps(simulation(landscape, req));
}

/**
 * `simulateImports` for a server: the event loop turns between reviews, so other requests are
 * answered while a long simulation runs. An aborted `signal` stops it at the next review.
 */
export function simulateImportsAsync(
  landscape: Landscape,
  req: SimulationRequest,
  opts: StepOptions = {},
): Promise<Simulation> {
  return runStepsAsync(simulation(landscape, req), opts);
}

export interface WhatIfChange {
  system: string;
  transport: string;
  before: { status: ImportStatus | "absent"; rc: ImportRc | null };
  after: { status: ImportStatus | "absent"; rc: ImportRc | null };
}

export interface WhatIf {
  base: Simulation;
  variant: Simulation;
  /** Imports whose status or return code differ between the two runs. */
  changes: WhatIfChange[];
}

/** Runs a simulation and a variant of it, and lists what the variant changes. */
export function whatIf(
  landscape: Landscape,
  base: SimulationRequest,
  variant: Partial<SimulationRequest>,
): WhatIf {
  const a = simulateImports(landscape, base);
  const merged: SimulationRequest = { ...base, ...variant };
  // A new order in the variant replaces the base's runs, and new runs replace its order.
  if (variant.order && !variant.steps) merged.steps = undefined;
  const b = simulateImports(landscape, merged);
  const changes: WhatIfChange[] = [];
  const systems = [...new Set([...a.systems.map((s) => s.system), ...b.systems.map((s) => s.system)])];
  for (const sid of systems) {
    const ra = a.systems.find((s) => s.system === sid);
    const rb = b.systems.find((s) => s.system === sid);
    const ids = [...new Set([...(ra?.imports ?? []), ...(rb?.imports ?? [])].map((x) => x.transport))];
    for (const id of ids) {
      const x = ra?.imports.find((i) => i.transport === id);
      const y = rb?.imports.find((i) => i.transport === id);
      const before = { status: x?.status ?? ("absent" as const), rc: x?.rc ?? null };
      const after = { status: y?.status ?? ("absent" as const), rc: y?.rc ?? null };
      if (before.status !== after.status || before.rc !== after.rc)
        changes.push({ system: sid, transport: id, before, after });
    }
  }
  return { base: a, variant: b, changes };
}

/**
 * What to re-import to undo a simulated import and every later one in the same system: for each
 * object they touched, the version active before the first of them (null: delete the object).
 */
export function rollbackTo(
  sim: Simulation,
  restorePointId: string,
): Array<{ key: string; version: number | null }> {
  const [sid] = restorePointId.split(":");
  const run = sim.systems.find((s) => s.system === sid);
  const points = (run?.imports ?? []).flatMap((i) => (i.restorePoint ? [i.restorePoint] : []));
  const from = points.findIndex((p) => p.id === restorePointId);
  if (from < 0) throw new Error(`unknown restore point ${restorePointId}`);
  const out = new Map<string, number | null>();
  for (const p of points.slice(from))
    for (const o of p.objects) if (!out.has(o.key)) out.set(o.key, o.before);
  return [...out].map(([key, version]) => ({ key, version })).sort((x, y) => (x.key < y.key ? -1 : 1));
}
