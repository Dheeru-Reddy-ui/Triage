/**
 * Release autopilot (plan P8): TRiage proposes the bundle for the next production window and a person
 * accepts it, all of it or some. The proposal is the planner's and the simulator's work on this
 * workspace's landscape: the transports waiting for production that no open release carries, in
 * import order, minus any that would block in the test system or in production, each with the reason.
 */
import { createHash } from "node:crypto";
import { type LandscapeIndex, pendingFor, planImportsAsync, simulateImportsAsync } from "@triage/core";
import { type Db, schema, withWorkspace } from "@triage/db";
import { windowAt } from "@triage/workflows/release";
import { and, eq, inArray } from "drizzle-orm";
import { ServiceError } from "../errors";
import { calendarOf } from "./calendar";
import { type Actor, createRelease, type ReleaseContext, releaseRoute } from "./service";
import { deployedTransports } from "./targets";

/** More than this waits for the next window: a release people can still read and approve. */
export const AUTOPILOT_MAX = 25;
/**
 * The autopilot plans and simulates the oldest this many transports waiting for production. Each is
 * a review in two systems, a second or more on real code, and newer ones wait for a later window
 * anyway.
 */
export const AUTOPILOT_SCAN = 40;
/**
 * The autopilot simulates at most this many changed objects per proposal, in import order. Each review
 * re-checks what the simulation's earlier imports changed, and a state a few hundred files away from
 * every parsed one is parsed again whole, holding the server for many seconds; a transport larger
 * than this on its own is better planned and reviewed by itself.
 */
export const AUTOPILOT_OBJECTS = 100;
const OPEN = ["draft", "running", "waiting", "blocked", "deployed"];

export interface ProposedItem {
  ref: string;
  description: string | null;
  /** The gate's decision in production, in the proposed order. */
  decision: string;
  rc: number;
}

export interface Proposal {
  route: { test: string; production: string };
  window: {
    opensAt: string;
    closesAt: string | null;
    openNow: boolean;
    freeze: { reason: string; until: string } | null;
  };
  name: string;
  items: ProposedItem[];
  /** Waiting for production but not proposed, and why. */
  left: Array<{ ref: string; reason: string }>;
  /** Waiting for production past the oldest `AUTOPILOT_SCAN`: a later proposal looks at them. */
  more: number;
  /** The planner's notes on the order. */
  notes: string[];
  basis: string;
}

/** The expensive half of a proposal: the plan and both simulations, shared while nothing changes. */
interface Simulated {
  /** The bundle and the waiting transports the planner brought along for it, in import order. */
  planned: string[];
  notes: string[];
  /** Why each left-out transport is left out. */
  out: Map<string, string>;
  /** Planned but past the object budget: a later proposal looks at them. */
  deferred: Set<string>;
  /** Objects the simulated transports change. */
  objects: number;
  outcome: Map<string, { decision: string; rc: number }>;
}

const simulations = new WeakMap<LandscapeIndex, Map<string, Promise<Simulated>>>();

/**
 * Proposals simulate one at a time in a process, at half its time (`duty`): on real code one takes
 * minutes, and the API answers requests meanwhile.
 */
let lane: Promise<unknown> = Promise.resolve();
function inLane<T>(run: () => Promise<T>): Promise<T> {
  const next = lane.then(run, run);
  lane = next.catch(() => {});
  return next;
}
const BACKGROUND = { duty: 0.5 };

/** One simulation per landscape and input: requests while it runs wait for the same one. */
function simulatedFor(idx: LandscapeIndex, key: string, run: () => Promise<Simulated>): Promise<Simulated> {
  const jobs = simulations.get(idx) ?? new Map<string, Promise<Simulated>>();
  simulations.set(idx, jobs);
  const hit = jobs.get(key);
  if (hit) {
    jobs.delete(key);
    jobs.set(key, hit);
    return hit;
  }
  const job = inLane(run);
  jobs.set(key, job);
  // A failed simulation isn't kept: the next request runs it again.
  job.catch(() => {
    if (jobs.get(key) === job) jobs.delete(key);
  });
  while (jobs.size > 8) jobs.delete(jobs.keys().next().value as string);
  return job;
}

async function simulate(
  idx: LandscapeIndex,
  route: { test: string; production: string },
  bundle: string[],
  waiting: ReadonlySet<string>,
  deployed: { test: string[]; production: string[] },
  prepare: ((system: string) => Promise<void>) | undefined,
  budget: number,
): Promise<Simulated> {
  await prepare?.(route.test);
  await prepare?.(route.production);
  const plan = await planImportsAsync(idx, { target: route.production, bundle }, BACKGROUND);
  const out = new Map<string, string>();
  for (const b of plan.blockers)
    if (!out.has(b.transport)) out.set(b.transport, `the planner can't import it safely: ${b.detail}`);
  // What the bundle needs comes along when it waits for production too.
  const planned = plan.order.filter((t) => bundle.includes(t) || waiting.has(t));
  for (const t of bundle) if (!planned.includes(t)) planned.push(t);
  // Within the object budget, in import order. What needs a left-out transport is left out with it;
  // past the budget the rest waits, since importing a later transport first could reorder versions.
  const needs = new Map<string, string[]>();
  for (const e of plan.edges)
    if (e.reason === "dependency") needs.set(e.to, [...(needs.get(e.to) ?? []), e.from]);
  const ordered: string[] = [];
  const deferred = new Set<string>();
  let objects = 0;
  for (const t of planned) {
    if (out.has(t)) continue;
    if (deferred.size > 0) {
      deferred.add(t);
      continue;
    }
    const missing = (needs.get(t) ?? []).find((f) => out.has(f));
    if (missing) {
      out.set(t, `it needs ${missing}, which is left out`);
      continue;
    }
    const size = idx.transport(t).items.length;
    if (size > budget) {
      out.set(
        t,
        `it changes ${size} objects, more than the autopilot simulates at once (${budget}): plan it on its own`,
      );
      continue;
    }
    if (objects + size > budget) {
      deferred.add(t);
      continue;
    }
    objects += size;
    ordered.push(t);
  }
  const outcome = new Map<string, { decision: string; rc: number }>();
  if (ordered.length) {
    // In each system on top of what this workspace already deployed there.
    const sim = await simulateImportsAsync(
      idx.landscape,
      {
        steps: ordered.map((t) => [t]),
        systems: [route.test, route.production],
        applied: { [route.test]: deployed.test, [route.production]: deployed.production },
      },
      BACKGROUND,
    );
    for (const run of sim.systems)
      for (const x of run.imports) {
        if (x.status === "already_imported") continue;
        if (x.status === "failed" || (x.rc ?? 0) >= 8) {
          if (!out.has(x.transport))
            out.set(
              x.transport,
              `would import into ${run.system} with RC ${x.rc ?? 12}${x.blockers[0] ? `: ${x.blockers[0].message}` : ""}`,
            );
        } else if (run.system === route.production)
          outcome.set(x.transport, { decision: x.decision ?? "PASS", rc: x.rc ?? 0 });
      }
  }
  return { planned, notes: plan.notes, out, deferred, objects, outcome };
}

/** The job's result if it settles within `ms`, else undefined (it keeps running). */
async function settleWithin<T>(job: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      job,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

interface ProposeOptions {
  production?: string | undefined;
  now?: number | undefined;
  prepare?: ((system: string) => Promise<void>) | undefined;
  /** How many of the oldest waiting transports to plan. Default `AUTOPILOT_SCAN`. */
  scan?: number | undefined;
  /** How many changed objects to simulate at most. Default `AUTOPILOT_OBJECTS`. */
  objects?: number | undefined;
}

/** The proposal for the next production window, waiting for its simulation however long it takes. */
export async function proposeRelease(
  db: Db,
  landscape: () => LandscapeIndex,
  workspaceId: string,
  opts: ProposeOptions = {},
): Promise<Proposal> {
  const p = await propose(db, landscape, workspaceId, opts);
  if (!p) throw new Error("the proposal wasn't made");
  return p;
}

/**
 * The proposal if it is ready within `ms`, else null: its simulation keeps running in the background,
 * and asking again later returns it.
 */
export function proposalWithin(
  db: Db,
  landscape: () => LandscapeIndex,
  workspaceId: string,
  ms: number,
  opts: ProposeOptions = {},
): Promise<Proposal | null> {
  return propose(db, landscape, workspaceId, opts, ms);
}

async function propose(
  db: Db,
  landscape: () => LandscapeIndex,
  workspaceId: string,
  opts: ProposeOptions,
  within?: number,
): Promise<Proposal | null> {
  const now = opts.now ?? Date.now();
  const idx = landscape();
  const route = releaseRoute(idx.landscape, opts.production ?? "K4P");
  const { cal, open, inTest, inProd } = await withWorkspace(db, workspaceId, async (tx) => ({
    cal: await calendarOf(tx, workspaceId, now),
    open: await tx
      .select({ ref: schema.releaseItems.ref, name: schema.releases.name })
      .from(schema.releaseItems)
      .innerJoin(schema.releases, eq(schema.releases.id, schema.releaseItems.releaseId))
      .where(and(eq(schema.releaseItems.kind, "transport"), inArray(schema.releases.status, OPEN))),
    inTest: await deployedTransports(tx, workspaceId, route.test),
    inProd: await deployedTransports(tx, workspaceId, route.production),
  }));
  const w = windowAt(cal, route.production, now);
  const opensAt = w.openNow ? now : (w.opensAt ?? now);

  const left: Proposal["left"] = [];
  const openBy = new Map(open.map((o) => [o.ref, o.name]));
  const prodDone = new Set(inProd);
  const candidates: string[] = [];
  for (const p of pendingFor(idx.landscape, route.production)) {
    if (prodDone.has(p.id)) continue;
    const inRelease = openBy.get(p.id);
    if (inRelease) left.push({ ref: p.id, reason: `in the open release "${inRelease}"` });
    else candidates.push(p.id);
  }
  const base = { route, window: windowOf(w, opensAt), name: nameFor(route.production, opensAt) };
  if (candidates.length === 0)
    return {
      ...base,
      items: [],
      left,
      more: 0,
      notes: [],
      basis: `Nothing new waits for ${route.production}.`,
    };

  // The oldest first: they have waited longest.
  const bundle = candidates.slice(0, Math.max(1, opts.scan ?? AUTOPILOT_SCAN));
  const budget = Math.max(1, opts.objects ?? AUTOPILOT_OBJECTS);
  const key = createHash("sha256")
    .update(JSON.stringify([route, bundle, budget, [...openBy.keys()].sort(), inTest, inProd]))
    .digest("base64url");
  const job = simulatedFor(idx, key, () =>
    simulate(
      idx,
      route,
      bundle,
      new Set(candidates),
      { test: inTest, production: inProd },
      opts.prepare,
      budget,
    ),
  );
  const s = within === undefined ? await job : await settleWithin(job, within);
  if (!s) return null;

  const items: ProposedItem[] = [];
  for (const t of s.planned) {
    if (s.deferred.has(t)) continue;
    const why = s.out.get(t);
    if (why) {
      left.push({ ref: t, reason: why });
      continue;
    }
    if (items.length >= AUTOPILOT_MAX) {
      left.push({
        ref: t,
        reason: `waits for the next window: a release carries at most ${AUTOPILOT_MAX} transports`,
      });
      continue;
    }
    const o = s.outcome.get(t) ?? { decision: "PASS", rc: 0 };
    items.push({
      ref: t,
      description: idx.transports.get(t)?.description ?? null,
      decision: o.decision,
      rc: o.rc,
    });
  }
  const n = candidates.length;
  const simulated = `simulated in ${route.test} and ${route.production} on top of this workspace's deploys`;
  const looked = new Set(s.planned.filter((t) => !s.deferred.has(t)));
  const pulled = s.planned.length - bundle.length;
  const scope =
    n > bundle.length
      ? `The oldest ${bundle.length}${pulled > 0 ? ` and ${pulled} transport${pulled === 1 ? "" : "s"} they need` : ""} ${
          bundle.length + pulled === 1 ? "was" : "were"
        }`
      : n === 1
        ? "It was"
        : "They were";
  return {
    ...base,
    items,
    left,
    more: candidates.filter((t) => !looked.has(t)).length,
    notes: s.notes.filter((note) => items.some((i) => note.includes(i.ref))),
    basis: `${n} transport${n === 1 ? "" : "s"} wait${n === 1 ? "s" : ""} for ${route.production} outside open releases. ${
      s.deferred.size > 0
        ? `${scope} planned for ${route.production}; those that fit in ${budget} changed object${budget === 1 ? "" : "s"}, the most the autopilot simulates at once, were ${simulated}, and ${s.deferred.size} more wait${s.deferred.size === 1 ? "s" : ""} for a later proposal.`
        : `${scope} planned for ${route.production} and ${simulated}.`
    }`,
  };
}

function windowOf(w: ReturnType<typeof windowAt>, opensAt: number): Proposal["window"] {
  return {
    opensAt: new Date(opensAt).toISOString(),
    closesAt: w.closesAt ? new Date(w.closesAt).toISOString() : null,
    openNow: w.openNow,
    freeze: w.freeze ? { reason: w.freeze.reason, until: new Date(w.freeze.until).toISOString() } : null,
  };
}

const nameFor = (production: string, opensAt: number) =>
  `${production} window ${new Date(opensAt).toISOString().slice(0, 10)}`;

/**
 * Accepts a proposal: the person's pick of its transports becomes a release planned for its window.
 * The proposal is made again first, so a release only carries what TRiage still proposes now.
 */
export async function acceptProposal(
  c: ReleaseContext & { prepare?: ((system: string) => Promise<void>) | undefined },
  workspaceId: string,
  actor: Actor,
  pick: { production?: string | undefined; refs: string[] },
): Promise<{ id: string }> {
  const p = await proposeRelease(c.db, c.landscape, workspaceId, {
    production: pick.production,
    now: c.now?.().getTime(),
    prepare: c.prepare,
  });
  const proposed = new Set(p.items.map((i) => i.ref));
  const refs = [...new Set(pick.refs)];
  if (refs.length === 0) throw new ServiceError(400, "pick at least one transport", "bad_request");
  const stale = refs.filter((r) => !proposed.has(r));
  if (stale.length)
    throw new ServiceError(
      409,
      `the proposal changed: ${stale.join(", ")} ${stale.length === 1 ? "is" : "are"} no longer in it`,
      "conflict",
    );
  // In the proposal's order: it is the planner's.
  const order = p.items.map((i) => i.ref).filter((r) => refs.includes(r));
  return createRelease(c, workspaceId, actor, {
    name: p.name,
    kind: "normal",
    production: p.route.production,
    items: order.map((ref) => ({ kind: "transport" as const, ref })),
    plannedFor: p.window.opensAt,
    via: "autopilot",
  });
}
