import { createRoute, z } from "@hono/zod-openapi";
import {
  blastRadius,
  type ChangeSet,
  deliveryMetrics,
  driftAlerts,
  importStats,
  type Landscape,
  pendingFor,
  planImportsAsync,
  routes,
  simulateImportsAsync,
} from "@triage/core";
import {
  findingsHeatmap,
  type LatestReview,
  latestReviews,
  listReviews,
  requirePermission,
  ServiceError,
} from "@triage/services";
import { compress } from "hono/compress";
import { type App, type Platform, principalOf } from "./platform";

/**
 * The landscape as the screens read it (plan P7): systems and routes, the changes table, one change
 * with its blast radius, the dashboard and a release preview from the planner and the simulator.
 * Until a workspace connects its own systems, every workspace reads the server's sample landscape;
 * its reviews stay its own.
 */

import type { LandscapeSource } from "@triage/ingest";

export { type LandscapeSource, landscapeSource } from "@triage/ingest";

const Problem = z.object({ error: z.string(), code: z.string().optional() });
const errors = {
  400: { description: "Bad request", content: { "application/json": { schema: Problem } } },
  401: { description: "No or bad credentials", content: { "application/json": { schema: Problem } } },
  403: { description: "Not allowed", content: { "application/json": { schema: Problem } } },
  404: { description: "Not found", content: { "application/json": { schema: Problem } } },
} as const;

const Latest = z
  .object({
    id: z.string(),
    target: z.string(),
    decision: z.enum(["PASS", "WARN", "BLOCK"]),
    needsHuman: z.boolean(),
    createdAt: z.string(),
  })
  .openapi("LatestReview");

const Drift = z
  .object({
    system: z.string(),
    kind: z.enum(["skipped_stage", "direct_customizing", "ahead_of_route"]),
    detail: z.string(),
    transport: z.string().optional(),
    object: z.string().optional(),
  })
  .openapi("DriftAlert");

const SystemView = z.object({
  sid: z.string(),
  role: z.string(),
  client: z.string(),
  line: z.string(),
  components: z.record(z.string(), z.string()),
  imported: z.number(),
  failed: z.number(),
  lastImportAt: z.string().optional(),
  /** Released changes not yet imported here. */
  waiting: z.number(),
  directCustomizing: z.number(),
});

const LandscapeView = z
  .object({
    about: z.string(),
    systems: z.array(SystemView),
    routes: z.array(z.object({ line: z.string(), systems: z.array(z.string()) })),
    drift: z.array(Drift),
  })
  .openapi("Landscape");

const ChangeRow = z
  .object({
    id: z.string(),
    kind: z.string(),
    author: z.string(),
    ticket: z.string().optional(),
    description: z.string(),
    status: z.string(),
    exportedAt: z.string().optional(),
    objects: z.number().openapi({ description: "How many objects the change carries" }),
    /** Systems the change was imported into. */
    imported: z.array(z.string()),
    urgent: z.boolean(),
    latest: Latest.optional(),
  })
  .openapi("ChangeRow");

const ChangeList = z
  .object({
    about: z.string(),
    target: z.string(),
    systems: z.array(z.object({ sid: z.string(), role: z.string(), client: z.string() })),
    changes: z.array(ChangeRow),
    nextCursor: z.string().nullable().optional(),
  })
  .openapi("ChangeList");

const BlastView = z.object({
  system: z.string(),
  roots: z.array(z.string()),
  affected: z.array(
    z.object({
      key: z.string(),
      depth: z.number(),
      path: z.array(z.string()),
      entry: z.string().optional(),
      usage30d: z.number().optional(),
    }),
  ),
  total: z.number(),
  entryPoints: z.record(z.string(), z.number()),
  usage30d: z.number(),
  usageSynthetic: z.boolean(),
});

const ChangeDetail = z
  .object({
    id: z.string(),
    kind: z.string(),
    author: z.string(),
    ticket: z.string().optional(),
    description: z.string(),
    status: z.string(),
    exportedAt: z.string().optional(),
    tasks: z.array(z.object({ id: z.string(), owner: z.string(), status: z.string() })),
    objects: z.array(
      z.object({ key: z.string(), v: z.number().optional(), op: z.string(), package: z.string() }),
    ),
    imported: z.record(z.string(), z.object({ rc: z.number(), at: z.string().optional() })),
    urgent: z.boolean(),
    target: z.string(),
    latest: Latest.optional(),
    blast: BlastView.nullable(),
    /** The target's code is still loading: ask again for the blast radius. */
    blastPending: z.boolean().optional(),
  })
  .openapi("ChangeDetail");

const Delivery = z.object({
  target: z.string(),
  days: z.number(),
  from: z.string(),
  to: z.string(),
  deployments: z.number(),
  deploymentDays: z.number(),
  perWeek: z.number(),
  changes: z.number(),
  leadTimeHours: z.object({ median: z.number(), p90: z.number() }).nullable(),
  failedImports: z.number(),
  changeFailureRate: z.number().nullable(),
  weekly: z.array(z.object({ week: z.string(), deployments: z.number(), changes: z.number() })),
});

const Dashboard = z
  .object({
    about: z.string(),
    target: z.string(),
    days: z.number(),
    readiness: z.object({
      waiting: z.number(),
      passedPrevious: z.number(),
      previous: z.string().optional(),
      reviewed: z.object({ PASS: z.number(), WARN: z.number(), BLOCK: z.number() }),
      needsHuman: z.number(),
      unreviewed: z.number(),
      next: z.array(
        z.object({
          id: z.string(),
          description: z.string(),
          author: z.string(),
          exportedAt: z.string().optional(),
          inPrevious: z.boolean(),
          latest: Latest.optional(),
        }),
      ),
    }),
    delivery: Delivery,
    heatmap: z.object({
      systems: z.array(z.string()),
      checks: z.array(z.string()),
      cells: z.array(
        z.object({
          system: z.string(),
          check: z.string(),
          findings: z.number(),
          reviews: z.number(),
          block: z.number(),
        }),
      ),
    }),
    recent: z.array(
      z.object({
        id: z.string(),
        change: z.string(),
        target: z.string(),
        decision: z.string(),
        needsHuman: z.boolean(),
        via: z.string(),
        createdAt: z.string(),
      }),
    ),
    drift: z.array(Drift),
    driftTotal: z.number(),
  })
  .openapi("Dashboard");

const PlanView = z.looseObject({
  target: z.string(),
  order: z.array(z.string()),
  steps: z.array(z.array(z.string())),
  edges: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      reason: z.string(),
      object: z.string(),
      detail: z.string(),
    }),
  ),
  decision: z.string(),
  notes: z.array(z.string()),
});

const ReleasePreview = z
  .object({
    target: z.string(),
    route: z.array(z.string()),
    changes: z.array(
      z.object({
        id: z.string(),
        description: z.string(),
        author: z.string(),
        kind: z.string(),
        requested: z.boolean(),
        latest: Latest.optional(),
      }),
    ),
    plan: PlanView,
    simulation: z.looseObject({ maxRc: z.number(), systems: z.array(z.looseObject({ system: z.string() })) }),
  })
  .openapi("ReleasePreview");

type Decision = "PASS" | "WARN" | "BLOCK";
const latestView = (r: LatestReview | undefined) =>
  r
    ? {
        id: r.id,
        target: r.target,
        decision: r.decision as Decision,
        needsHuman: r.needsHuman,
        createdAt: r.createdAt,
      }
    : undefined;

/** The production system of the first route, else the last system. */
function defaultTarget(L: Landscape): string {
  return (L.systems.find((s) => s.role === "PRD") ?? L.systems[L.systems.length - 1])?.sid ?? "";
}

/** Systems a release to `target` passes, after development: QA, then production. */
function routeTo(L: Landscape, target: string): string[] {
  for (const r of routes(L)) {
    const i = r.systems.indexOf(target);
    if (i >= 0)
      return r.systems.slice(0, i + 1).filter((sid) => L.systems.find((s) => s.sid === sid)?.role !== "DEV");
  }
  return [target];
}

const PRIORITY = (l: LatestReview | undefined, inPrevious: boolean): number =>
  l?.decision === "BLOCK" ? 0 : l?.needsHuman || l?.decision === "WARN" ? 1 : l ? 2 : inPrevious ? 3 : 4;

export function mountLandscape(app: App, land: LandscapeSource, platform: Platform): void {
  // The table of every change is large; JSON compresses about tenfold. Streams are left alone.
  for (const path of ["/v1/changes", "/v1/dashboard", "/v1/landscape"]) app.use(path, compress());

  const targetOf = (L: Landscape, asked: string | undefined): string => {
    const t = asked ?? defaultTarget(L);
    if (!L.systems.some((s) => s.sid === t)) throw new ServiceError(404, `unknown system ${t}`, "not_found");
    return t;
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/landscape",
      tags: ["landscape"],
      summary: "Systems, transport routes and drift",
      responses: {
        200: { description: "The landscape", content: { "application/json": { schema: LandscapeView } } },
        ...errors,
      },
    }),
    (c) => {
      requirePermission(principalOf(c), "changes:read");
      const L = land.index().landscape;
      const stats = importStats(L);
      return c.json(
        {
          about: land.about,
          systems: L.systems.map((s) => ({
            sid: s.sid,
            role: s.role,
            client: s.client,
            line: s.line,
            components: s.components,
            imported: stats[s.sid]?.imported ?? 0,
            failed: stats[s.sid]?.failed ?? 0,
            ...(stats[s.sid]?.lastImportAt ? { lastImportAt: stats[s.sid]?.lastImportAt } : {}),
            waiting: s.role === "DEV" ? 0 : pendingFor(L, s.sid).length,
            directCustomizing: (L.state[s.sid]?.customizing ?? []).filter((x) => x.direct).length,
          })),
          routes: routes(L),
          drift: driftAlerts(L),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/changes",
      tags: ["landscape"],
      summary: "Every change, with its newest review against a target",
      request: {
        query: z.object({
          target: z.string().max(10).optional(),
          cursor: z.string().max(128).optional(),
          limit: z.coerce.number().int().min(1).max(200).optional(),
        }),
      },
      responses: {
        200: { description: "Systems and changes", content: { "application/json": { schema: ChangeList } } },
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const L = land.index().landscape;
      const target = targetOf(L, c.req.valid("query").target);
      const { limit, cursor } = c.req.valid("query");
      const start = cursor
        ? L.transports.findIndex((t) => Buffer.from(t.id).toString("base64url") === cursor) + 1
        : 0;
      if (cursor && !start) throw new ServiceError(400, "Invalid cursor");
      const page = L.transports.slice(start, start + (limit ?? (cursor ? 50 : L.transports.length)));
      const last = page.at(-1);
      const latest = new Map(
        (await latestReviews(platform.db, p.workspace.id, target)).map((r) => [r.change, r]),
      );
      return c.json(
        {
          about: land.about,
          target,
          systems: L.systems.map((s) => ({ sid: s.sid, role: s.role, client: s.client })),
          ...(limit || cursor
            ? {
                nextCursor:
                  last && start + page.length < L.transports.length
                    ? Buffer.from(last.id).toString("base64url")
                    : null,
              }
            : {}),
          changes: page.map((t) => ({
            id: t.id,
            kind: t.kind,
            author: t.author,
            ...(t.ticket ? { ticket: t.ticket } : {}),
            description: t.description,
            status: t.status,
            ...(t.exportedAt ? { exportedAt: t.exportedAt } : {}),
            objects: t.items.length,
            imported: Object.keys(t.imported),
            urgent: Boolean(t.attributes.urgent),
            ...(latest.has(t.id) ? { latest: latestView(latest.get(t.id)) } : {}),
          })),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/changes/{id}",
      tags: ["landscape"],
      summary: "One change: its objects, imports, newest review and blast radius in a target",
      request: {
        params: z.object({ id: z.string().min(1).max(40) }),
        query: z.object({ target: z.string().max(10).optional() }),
      },
      responses: {
        200: { description: "The change", content: { "application/json": { schema: ChangeDetail } } },
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const idx = land.index();
      const L = idx.landscape;
      const { id } = c.req.valid("param");
      const t = idx.transports.get(id) as ChangeSet | undefined;
      if (!t) throw new ServiceError(404, `unknown change ${id}`, "not_found");
      const target = targetOf(L, c.req.valid("query").target);
      // The blast radius reads the target's code, which a freshly started server is still loading
      // (up to a minute for the replayed history). The change itself doesn't wait for it: it answers
      // within a quarter of a second, says the blast radius is pending, and the page asks again.
      const codeReady = await land.readyWithin(target, 250);
      const latest = (await latestReviews(platform.db, p.workspace.id, target)).find((r) => r.change === id);
      let blast: z.infer<typeof BlastView> | null = null;
      if (codeReady)
        try {
          const b = blastRadius(idx, { system: target, change: id, maxDepth: 4 });
          blast = {
            system: b.system,
            roots: b.roots,
            affected: b.affected.slice(0, 40).map((n) => ({
              key: n.key,
              depth: n.depth,
              path: n.path,
              ...(n.entry ? { entry: n.entry } : {}),
              ...(n.usage30d !== undefined ? { usage30d: n.usage30d } : {}),
            })),
            total: b.affected.length,
            entryPoints: Object.fromEntries(Object.entries(b.entryPoints).map(([k, v]) => [k, v.length])),
            usage30d: b.usage30d,
            usageSynthetic: b.usageSynthetic,
          };
        } catch {
          // A change whose objects can't be traced (no source loaded) has no blast radius to show.
        }
      const pkg = new Map(L.objects.map((o) => [o.key, o.package]));
      return c.json(
        {
          id: t.id,
          kind: t.kind,
          author: t.author,
          ...(t.ticket ? { ticket: t.ticket } : {}),
          description: t.description,
          status: t.status,
          ...(t.exportedAt ? { exportedAt: t.exportedAt } : {}),
          tasks: t.tasks.map((k) => ({ id: k.id, owner: k.owner, status: k.status })),
          objects: t.items.map((i) => ({
            key: i.key,
            ...(i.v !== undefined ? { v: i.v } : {}),
            op: i.op,
            package: pkg.get(i.key) ?? "",
          })),
          imported: Object.fromEntries(
            Object.entries(t.imported).map(([sid, imp]) => [
              sid,
              { rc: imp.rc, ...(imp.at ? { at: imp.at } : {}) },
            ]),
          ),
          urgent: Boolean(t.attributes.urgent),
          target,
          ...(latest ? { latest: latestView(latest) } : {}),
          blast,
          ...(codeReady ? {} : { blastPending: true }),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/dashboard",
      tags: ["landscape"],
      summary: "Release readiness, delivery metrics, findings heatmap, recent reviews and drift",
      request: {
        query: z.object({
          target: z.string().max(10).optional(),
          days: z.coerce.number().int().min(7).max(365).optional(),
        }),
      },
      responses: {
        200: { description: "The dashboard", content: { "application/json": { schema: Dashboard } } },
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const q = c.req.valid("query");
      const L = land.index().landscape;
      const target = targetOf(L, q.target);
      const days = q.days ?? 90;
      const now = platform.now?.() ?? new Date();
      const ws = p.workspace.id;
      const [latest, cells, recent] = await Promise.all([
        latestReviews(platform.db, ws, target),
        findingsHeatmap(platform.db, ws, new Date(now.getTime() - days * 86_400_000)),
        listReviews(platform.db, ws, { limit: 8 }),
      ]);
      const byChange = new Map(latest.map((r) => [r.change, r]));
      const pending = pendingFor(L, target);
      const tById = new Map(L.transports.map((t) => [t.id, t]));
      const reviewed = { PASS: 0, WARN: 0, BLOCK: 0 };
      let needsHuman = 0;
      for (const w of pending) {
        const l = byChange.get(w.id);
        if (!l) continue;
        reviewed[l.decision as Decision]++;
        if (l.needsHuman) needsHuman++;
      }
      const next = pending
        .map((w) => ({ w, l: byChange.get(w.id) }))
        .sort(
          (a, b) =>
            PRIORITY(a.l, a.w.inPrevious) - PRIORITY(b.l, b.w.inPrevious) ||
            (b.w.exportedAt ?? "").localeCompare(a.w.exportedAt ?? ""),
        )
        .slice(0, 8)
        .map(({ w, l }) => ({
          id: w.id,
          description: tById.get(w.id)?.description ?? "",
          author: tById.get(w.id)?.author ?? "",
          ...(w.exportedAt ? { exportedAt: w.exportedAt } : {}),
          inPrevious: w.inPrevious,
          ...(l ? { latest: latestView(l) } : {}),
        }));
      const drift = driftAlerts(L, 500);
      const routed = routes(L).flatMap((r) => r.systems);
      const prev = routeTo(L, target).at(-2);
      return c.json(
        {
          about: land.about,
          target,
          days,
          readiness: {
            waiting: pending.length,
            passedPrevious: pending.filter((w) => w.inPrevious).length,
            ...(prev ? { previous: prev } : {}),
            reviewed,
            needsHuman,
            unreviewed: pending.length - reviewed.PASS - reviewed.WARN - reviewed.BLOCK,
            next,
          },
          delivery: deliveryMetrics(L, target, now, days),
          heatmap: {
            systems: routed.filter((sid) => L.systems.find((s) => s.sid === sid)?.role !== "DEV"),
            checks: [...new Set(cells.map((x) => x.check))].sort(),
            cells,
          },
          recent: recent.map((r) => ({
            id: r.id,
            change: r.change,
            target: r.target,
            decision: r.decision,
            needsHuman: r.needsHuman,
            via: r.via,
            createdAt: r.createdAt,
          })),
          drift: drift.slice(0, 5),
          driftTotal: drift.length,
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/release-preview",
      tags: ["landscape"],
      summary: "Plan and simulate importing a set of changes into a target",
      request: {
        query: z.object({
          target: z.string().max(10).optional(),
          changes: z.string().min(1).max(2000).openapi({ example: "K4DK900231,K4DK900240" }),
        }),
      },
      responses: {
        200: {
          description: "The plan and its simulation",
          content: { "application/json": { schema: ReleasePreview } },
        },
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const q = c.req.valid("query");
      const idx = land.index();
      const L = idx.landscape;
      const target = targetOf(L, q.target);
      const asked = [
        ...new Set(
          q.changes
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ];
      if (asked.length === 0 || asked.length > 40)
        throw new ServiceError(400, "name between 1 and 40 changes, separated by commas", "bad_request");
      const unknown = asked.filter((id) => !idx.transports.has(id));
      if (unknown.length) throw new ServiceError(404, `unknown change ${unknown.join(", ")}`, "not_found");
      await land.prepare(target);
      const route = routeTo(L, target);
      for (const sid of route) if (sid !== target) await land.prepare(sid);
      const plan = await planImportsAsync(idx, { target, bundle: asked });
      const simulation = await simulateImportsAsync(L, { steps: plan.steps, systems: route });
      const latest = new Map(
        (await latestReviews(platform.db, p.workspace.id, target)).map((r) => [r.change, r]),
      );
      return c.json(
        {
          target,
          route,
          changes: plan.order.map((id) => {
            const t = idx.transports.get(id) as ChangeSet;
            return {
              id,
              description: t.description,
              author: t.author,
              kind: t.kind,
              requested: asked.includes(id),
              ...(latest.has(id) ? { latest: latestView(latest.get(id)) } : {}),
            };
          }),
          plan: plan as unknown as z.infer<typeof PlanView>,
          simulation: simulation as unknown as z.infer<typeof ReleasePreview>["simulation"],
        },
        200,
      );
    },
  );
}
