import { DirectedGraph } from "graphology";
import { stronglyConnectedComponents } from "graphology-components";
import { candidateKeys, MemberResolver, resolveRef } from "../abap/members";
import type { AbapRef } from "../abap/refs";
import { isResolvable } from "../checks/dependency";
import { GateContext } from "../gate/context";
import { applyChange, LandscapeIndex } from "../model/landscape";
import type { ChangeSet, Decision, Landscape } from "../model/types";
import { runSteps, runStepsAsync, type StepOptions, type Steps } from "./steps";

/**
 * Planner v2 (planner policy v1, docs/planner-policy.md): the import order of a bundle of
 * transports into one target, the transports it has to bring along (smallest safe bundle), cycles
 * that need one import run, and what no order can fix.
 */

export interface PlanRequest {
  /** Target system SID. */
  target: string;
  /** The change the plan is for. Alone, it is the bundle the plan grows from. */
  change?: string | undefined;
  /** Transports to import together, in the proposed order. */
  bundle?: string[] | undefined;
  /** Add the not-yet-imported transports the bundle depends on. Default true. */
  complete?: boolean | undefined;
}

export type EdgeReason = "dependency" | "version";

export interface PlanEdge {
  from: string;
  to: string;
  reason: EdgeReason;
  /** Object of `to` that needs `from` (dependency), or the object both carry (version). */
  object: string;
  detail: string;
}

export interface PlanAddition {
  transport: string;
  requiredBy: string;
  object: string;
  detail: string;
}

export type BlockerReason = "missing_dependency" | "unreleased_dependency" | "outside_bundle" | "downgrade";

export interface PlanBlocker {
  transport: string;
  object: string;
  reason: BlockerReason;
  detail: string;
  /** The transport involved: the modifiable or out-of-bundle provider, or the downgrading one. */
  ref?: string | undefined;
}

export interface PlanMove {
  transport: string;
  ahead: string;
  reason: EdgeReason;
  object: string;
}

export interface ImportPlan {
  target: string;
  /** Import order of the whole bundle; transports of one cycle are adjacent. */
  order: string[];
  /** The order as import steps; a step with several transports is a cycle, imported in one run. */
  steps: string[][];
  cycles: string[][];
  edges: PlanEdge[];
  added: PlanAddition[];
  moved: PlanMove[];
  blockers: PlanBlocker[];
  /** Transports of the request already imported into the target. */
  alreadyImported: string[];
  decision: Decision;
  /** One sentence per notable fact, for people. */
  notes: string[];
}

interface Need {
  object: string;
  ref: AbapRef;
  detail: string;
  /** Not-yet-imported transports that make the reference resolve, in export order. */
  providers: ChangeSet[];
}

function describeRef(r: AbapRef): string {
  return r.member ? `${r.name}->${r.member}` : r.name;
}

/** What a transport needs from other transports to work in the target. */
export function needsOf(idx: LandscapeIndex, target: string, id: string): Need[] {
  return runSteps(needsSteps(idx, target, id));
}

/** `needsOf` a step per object: a transport can carry hundreds, each a second's work on real code. */
function* needsSteps(idx: LandscapeIndex, target: string, id: string): Steps<Need[]> {
  const ctx = new GateContext(idx, { change: id, target });
  const after = ctx.members("after");
  const before = ctx.members("before");
  const inFlight = ctx.inFlight().sort((a, b) => idx.compareExport(a.id, b.id));
  const out: Need[] = [];
  const seen = new Set<string>();
  for (const item of ctx.change.items) {
    if (item.op !== "modify") continue;
    yield;
    const ver = ctx.changeVersion(item.key);
    if (!ver || ver.deleted) continue;
    const old = ctx.version(item.key, "before");
    const oldMissing = new Set<string>();
    for (const r of ctx.refsOf(item.key, old)) {
      if (isResolvable(ctx, r) && resolveRef(r, ctx.before, before).status !== "ok")
        oldMissing.add(describeRef(r));
    }
    for (const r of ctx.refsOf(item.key, ver)) {
      if (!isResolvable(ctx, r)) continue;
      const what = describeRef(r);
      if (oldMissing.has(what) || seen.has(`${item.key}|${what}`)) continue;
      if (resolveRef(r, ctx.after, after).status === "ok") continue;
      seen.add(`${item.key}|${what}`);
      let keys = candidateKeys(r.kind, r.name);
      if (r.memberKind === "field") keys = keys.filter((k) => /^(TABL|VIEW|DDLS):/.test(k));
      // Each transport that carries the object is checked in its own state, which can mean parsing
      // its version of a large class: a step each.
      const providers: typeof inFlight = [];
      for (const t of inFlight) {
        if (!t.items.some((i) => i.op === "modify" && keys.includes(i.key))) continue;
        const state = applyChange(ctx.after, t);
        if (resolveRef(r, state, new MemberResolver(idx, state)).status === "ok") providers.push(t);
        yield;
      }
      const at = r.line > 0 ? ` (line ${r.line})` : "";
      out.push({ object: item.key, ref: r, detail: `${item.key}${at} uses ${what}`, providers });
    }
  }
  return out;
}

/**
 * Order inside one import run. tp imports a run's transports in this order and the last one wins
 * for an object carried twice, so versions must go up: a topological order of the version edges
 * between the members, ties by export. Version edges alone form a cycle only when two objects'
 * versions cross between the same transports; then no order works and export order is kept.
 */
function orderWithin(
  members: string[],
  edges: PlanEdge[],
  byExport: (a: string, b: string) => number,
): string[] {
  const inRun = new Set(members);
  const indeg = new Map(members.map((m) => [m, 0]));
  const succ = new Map(members.map((m) => [m, [] as string[]]));
  for (const e of edges) {
    if (e.reason !== "version" || !inRun.has(e.from) || !inRun.has(e.to) || e.from === e.to) continue;
    (succ.get(e.from) as string[]).push(e.to);
    indeg.set(e.to, (indeg.get(e.to) as number) + 1);
  }
  const ready = members.filter((m) => indeg.get(m) === 0);
  const out: string[] = [];
  while (ready.length > 0) {
    ready.sort(byExport);
    const m = ready.shift() as string;
    out.push(m);
    for (const n of succ.get(m) as string[]) {
      indeg.set(n, (indeg.get(n) as number) - 1);
      if (indeg.get(n) === 0) ready.push(n);
    }
  }
  return out.length === members.length ? out : members;
}

/** Comparator of carriers of one object: version for two modifications, else export order. */
function carrierOrder(idx: LandscapeIndex) {
  return (a: { id: string; v: number; op: string }, b: { id: string; v: number; op: string }) =>
    (a.op === "modify" && b.op === "modify" && a.v !== b.v ? a.v - b.v : 0) || idx.compareExport(a.id, b.id);
}

export function planImports(landscape: Landscape | LandscapeIndex, req: PlanRequest): ImportPlan {
  return runSteps(planning(landscape, req));
}

/**
 * `planImports` for a server: the event loop turns after each transport's needs are worked out, which
 * on real code takes about a second each. An aborted `signal` stops it at the next transport.
 */
export function planImportsAsync(
  landscape: Landscape | LandscapeIndex,
  req: PlanRequest,
  opts: StepOptions = {},
): Promise<ImportPlan> {
  return runStepsAsync(planning(landscape, req), opts);
}

function* planning(landscape: Landscape | LandscapeIndex, req: PlanRequest): Steps<ImportPlan> {
  const idx = landscape instanceof LandscapeIndex ? landscape : new LandscapeIndex(landscape);
  const target = idx.system(req.target).sid;
  const complete = req.complete ?? true;

  let proposed = req.bundle ? [...req.bundle] : req.change ? [req.change] : idx.defaultQueue(target);
  if (req.change && !proposed.includes(req.change)) proposed.push(req.change);
  proposed = proposed.filter((id, i) => proposed.indexOf(id) === i);
  for (const id of proposed) idx.transport(id);
  const alreadyImported = proposed.filter((id) => idx.isImported(id, target));
  proposed = proposed.filter((id) => !idx.isImported(id, target));

  const byExport = (a: string, b: string) => idx.compareExport(a, b) || (a < b ? -1 : a > b ? 1 : 0);
  const work = new Set(proposed);
  const queue = [...proposed];
  const edges: PlanEdge[] = [];
  const added: PlanAddition[] = [];
  const blockers: PlanBlocker[] = [];

  // Dependencies, growing the bundle. Processing in export order makes the result depend on the
  // bundle's contents, not on how it is listed.
  while (queue.length > 0) {
    queue.sort(byExport);
    const id = queue.shift() as string;
    const needs = yield* needsSteps(idx, target, id);
    for (const need of needs) {
      const inBundle = need.providers.find((p) => work.has(p.id));
      const released = need.providers.find((p) => p.status === "released");
      const chosen = inBundle ?? (complete ? released : undefined);
      if (chosen) {
        edges.push({
          from: chosen.id,
          to: id,
          reason: "dependency",
          object: need.object,
          detail: `${need.detail}, which ${chosen.id} ships`,
        });
        if (!work.has(chosen.id)) {
          work.add(chosen.id);
          queue.push(chosen.id);
          added.push({ transport: chosen.id, requiredBy: id, object: need.object, detail: need.detail });
        }
        continue;
      }
      const modifiable = need.providers.find((p) => p.status === "modifiable");
      const reason: BlockerReason = released
        ? "outside_bundle"
        : modifiable
          ? "unreleased_dependency"
          : "missing_dependency";
      const ref = released?.id ?? modifiable?.id;
      const why =
        reason === "outside_bundle"
          ? `it ships with ${ref}, which is not in the bundle`
          : reason === "unreleased_dependency"
            ? `it ships with ${ref}, which is not released`
            : `no transport that is not yet imported ships it`;
      blockers.push({ transport: id, object: need.object, reason, detail: `${need.detail}; ${why}`, ref });
    }
  }

  // Version order between carriers of the same object, and downgrades against the target.
  const active = idx.active(target);
  const byObject = new Map<string, Array<{ id: string; v: number; op: string }>>();
  for (const id of [...work].sort(byExport)) {
    for (const item of idx.transport(id).items) {
      const list = byObject.get(item.key) ?? [];
      list.push({ id, v: item.v ?? 0, op: item.op });
      byObject.set(item.key, list);
      const current = active.get(item.key);
      if (item.op === "modify" && item.v !== undefined && current !== undefined && item.v < current) {
        blockers.push({
          transport: id,
          object: item.key,
          reason: "downgrade",
          detail: `${id} carries ${item.key} version ${item.v}, older than version ${current} in ${target}`,
          ref: id,
        });
      }
    }
  }
  for (const [object, list] of [...byObject].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (list.length < 2) continue;
    list.sort(carrierOrder(idx));
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1] as { id: string; v: number; op: string };
      const b = list[i] as { id: string; v: number; op: string };
      if (a.id === b.id) continue;
      const what = (x: { v: number; op: string }) => (x.op === "delete" ? "its deletion" : `version ${x.v}`);
      edges.push({
        from: a.id,
        to: b.id,
        reason: "version",
        object,
        detail: `${a.id} carries ${what(a)} of ${object}, ${b.id} ${what(b)}`,
      });
    }
  }

  // The graph, its cycles and a deterministic topological order of its components.
  const graph = new DirectedGraph();
  for (const id of [...work].sort(byExport)) graph.addNode(id);
  for (const e of edges) graph.mergeEdge(e.from, e.to);
  const components = stronglyConnectedComponents(graph).map((c) => [...c].sort(byExport));
  components.sort((a, b) => byExport(a[0] as string, b[0] as string));
  const compOf = new Map<string, number>();
  components.forEach((c, i) => {
    for (const n of c) compOf.set(n, i);
  });
  const succ = components.map(() => new Set<number>());
  const indeg = components.map(() => 0);
  graph.forEachEdge((_e, _attrs, s, t) => {
    const cs = compOf.get(s) as number;
    const ct = compOf.get(t) as number;
    if (cs !== ct && !(succ[cs] as Set<number>).has(ct)) {
      (succ[cs] as Set<number>).add(ct);
      indeg[ct] = (indeg[ct] as number) + 1;
    }
  });
  // Components are sorted by their first member's export order, so the smallest ready index wins.
  const ready = indeg.flatMap((d, i) => (d === 0 ? [i] : []));
  const steps: string[][] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => a - b);
    const c = ready.shift() as number;
    steps.push(orderWithin(components[c] as string[], edges, byExport));
    for (const n of succ[c] as Set<number>) {
      indeg[n] = (indeg[n] as number) - 1;
      if (indeg[n] === 0) ready.push(n);
    }
  }
  const order = steps.flat();
  const cycles = steps.filter((s) => s.length > 1);

  // Moves the edges force against the proposed order.
  const position = new Map(proposed.map((id, i) => [id, i]));
  const moved: PlanMove[] = [];
  const movedSeen = new Set<string>();
  for (const e of edges) {
    const pf = position.get(e.from);
    const pt = position.get(e.to);
    if (pf === undefined || pt === undefined || pf < pt || movedSeen.has(`${e.from}|${e.to}`)) continue;
    // Inside a cycle nothing goes first: the whole step is one import run.
    if (compOf.get(e.from) === compOf.get(e.to)) continue;
    movedSeen.add(`${e.from}|${e.to}`);
    moved.push({ transport: e.from, ahead: e.to, reason: e.reason, object: e.object });
  }

  edges.sort(
    (a, b) =>
      byExport(a.from, b.from) ||
      byExport(a.to, b.to) ||
      (a.object < b.object ? -1 : a.object > b.object ? 1 : 0),
  );
  const decision: Decision =
    blockers.length > 0
      ? "BLOCK"
      : cycles.length > 0 || added.length > 0 || moved.length > 0
        ? "WARN"
        : "PASS";

  const notes: string[] = [];
  for (const m of moved) {
    const e = edges.find((x) => x.from === m.transport && x.to === m.ahead);
    notes.push(`Import ${m.transport} before ${m.ahead}: ${e?.detail ?? m.object}.`);
  }
  for (const a of added) notes.push(`${a.transport} is added to the bundle: ${a.detail}, which it ships.`);
  for (const c of cycles) notes.push(`${c.join(", ")} depend on each other: import them in one run.`);
  for (const b of blockers) notes.push(`${b.transport} cannot be imported safely: ${b.detail}.`);
  for (const id of alreadyImported) notes.push(`${id} is already imported into ${target} and is left out.`);

  return { target, order, steps, cycles, edges, added, moved, blockers, alreadyImported, decision, notes };
}

/** The smallest set of transports the change needs in the target, in import order. */
export function smallestSafeBundle(
  landscape: Landscape | LandscapeIndex,
  change: string,
  target: string,
): string[] {
  return planImports(landscape, { target, change }).order;
}
