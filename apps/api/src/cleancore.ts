import { createRoute, z } from "@hono/zod-openapi";
import type { AiRouter } from "@triage/ai";
import {
  type CleanCoreUse,
  cleanCoreSarif,
  isCodeKey,
  type Landscape,
  type LandscapeIndex,
  type ObjectCleanCore,
  REASON_TEXT,
  type Rollup,
} from "@triage/core";
import type { LandscapeSource } from "@triage/ingest";
import {
  type CleanCore,
  type FixModel,
  type ObjectView,
  requirePermission,
  reserveSharedAi,
  routerFixModel,
  ServiceError,
  suggestFix,
} from "@triage/services";
import { type App, type Platform, principalOf } from "./platform";

/**
 * The clean-core advisor (plan P10, API G.3, ADR-028): the level of every SAP object a customer
 * object uses, from SAP's Cloudification Repository, rolled up per object, package, transport and
 * system, the trend over time, SARIF for code scanning, and fix suggestions shown only once
 * abaplint finds nothing new with them.
 */

export interface CleanCoreApiDeps {
  /** Undefined when data/catalog has no Cloudification Repository: the routes say so. */
  advisor?: CleanCore | undefined;
  /** The shared model, for fixes no rule writes (within the AI quota). */
  router?: AiRouter | undefined;
  /** TRiage's version, for SARIF's tool. */
  version: string;
  now?: (() => Date) | undefined;
}

const Problem = z.object({ error: z.string(), code: z.string().optional() });
const problem = (description: string) => ({
  description,
  content: { "application/json": { schema: Problem } },
});
const errors = {
  400: problem("Bad request"),
  401: problem("No or bad credentials"),
  403: problem("Not allowed"),
  404: problem("Not found"),
  503: problem("The Cloudification Repository isn't loaded, or the system's code is still loading"),
} as const;
const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: {
    "application/json": { schema },
    "application/sarif+json": { schema: z.object({}).passthrough() },
  },
});

const Level = z.enum(["A", "B", "C", "D"]);
const Counts = z.object({ A: z.int(), B: z.int(), C: z.int(), D: z.int() });
const RollupView = z
  .object({ level: Level.nullable(), counts: Counts, objects: z.int(), none: z.int() })
  .openapi("CleanCoreRollup");

const Use = z
  .object({
    name: z.string(),
    object: z.string().describe("The SAP object in the repository's terms, such as TABL:BSEG"),
    kind: z.string(),
    file: z.string().optional(),
    line: z.int(),
    count: z.int(),
    write: z.literal(true).optional(),
    level: Level,
    state: z
      .string()
      .describe("The repository's state: released, classicAPI, notToBeReleased, noAPI…, or unknown"),
    reason: z.string(),
    why: z.string(),
    successors: z.array(z.string()),
    successorConcept: z.string().optional(),
    successorLevels: z.array(z.object({ key: z.string(), level: Level, state: z.string() })),
    fixable: z.enum(["rules", "model"]).nullable(),
  })
  .openapi("CleanCoreUse");

const ObjectLevels = z
  .object({
    key: z.string(),
    v: z.int().optional(),
    cloud: z.boolean().describe("Written in ABAP for Cloud Development"),
    level: Level.nullable().describe("The worst level of its uses; null when it uses no SAP object"),
    package: z.string().nullable(),
    uses: z.array(Use),
  })
  .openapi("CleanCoreObject");

const Catalog = z.object({ commit: z.string().nullable(), entries: z.int() });

const SystemLevels = z
  .object({
    system: z.string(),
    catalog: Catalog,
    rollup: RollupView,
    packages: z.array(RollupView.extend({ package: z.string() })),
  })
  .openapi("CleanCoreSystem");

const PackageLevels = z
  .object({
    system: z.string(),
    package: z.string(),
    rollup: RollupView,
    objects: z.array(
      z.object({
        key: z.string(),
        level: Level.nullable(),
        cloud: z.boolean(),
        uses: z.int(),
        counts: Counts.describe("Uses at each level"),
        worst: z.array(Use).describe("Up to three of its worst uses"),
      }),
    ),
  })
  .openapi("CleanCorePackage");

const ChangeLevels = z
  .object({
    change: z.string(),
    target: z.string(),
    level: Level.nullable().describe("The worst level of its objects as it ships them"),
    introduced: Level.nullable().describe("The worst level among the uses it adds"),
    objects: z.array(
      ObjectLevels.extend({
        before: z.object({ v: z.int().optional(), level: Level.nullable() }).nullable(),
        introduced: z.array(z.string()).describe("Uses this change adds, as `object|r` or `object|w`"),
        introducedLevel: Level.nullable(),
      }),
    ),
  })
  .openapi("CleanCoreChange");

const ChangesLevels = z
  .object({
    target: z.string(),
    levels: z.array(
      z.object({
        id: z.string(),
        level: Level.nullable().describe("The worst level of its objects as it ships them"),
        introduced: Level.nullable().describe("The worst level among the uses it adds"),
      }),
    ),
  })
  .openapi("CleanCoreChanges");

const TrendPoint = z.object({
  month: z.string(),
  counts: Counts,
  none: z.int(),
  objects: z.int(),
  imports: z.int(),
});
const Trend = z
  .discriminatedUnion("status", [
    z.object({
      status: z.literal("ready"),
      system: z.string(),
      package: z.string().nullable(),
      points: z.array(TrendPoint),
      versions: z.int(),
    }),
    z.object({
      status: z.literal("pending"),
      system: z.string(),
      package: z.string().nullable(),
      done: z.int(),
      startedAt: z.string(),
    }),
    z.object({
      status: z.literal("failed"),
      system: z.string(),
      package: z.string().nullable(),
      error: z.string(),
    }),
  ])
  .openapi("CleanCoreTrend");

const Fix = z
  .discriminatedUnion("status", [
    z.object({
      status: z.literal("verified"),
      object: z.string(),
      use: z.string(),
      file: z.string(),
      before: z.string(),
      after: z.string(),
      by: z.enum(["rules", "model"]),
      explanation: z.string(),
      successor: z.string().nullable(),
      levelBefore: Level.nullable(),
      levelAfter: Level.nullable(),
      check: z.object({ tool: z.literal("abaplint"), newIssues: z.literal(0), checked: z.int() }),
    }),
    z.object({
      status: z.literal("rejected"),
      object: z.string(),
      use: z.string(),
      by: z.enum(["rules", "model"]),
      reason: z.string(),
      newIssues: z.array(z.object({ row: z.int().optional(), message: z.string() })).optional(),
    }),
    z.object({
      status: z.literal("none"),
      object: z.string(),
      use: z.string(),
      reason: z.string(),
      modelMay: z.literal(true).optional(),
    }),
  ])
  .openapi("CleanCoreFix");

const SystemQuery = z.object({ system: z.string().max(10).optional() });
const Format = z.enum(["json", "sarif"]).optional().describe("sarif: SARIF 2.1.0, for code scanning");

function useView(advisor: CleanCore, u: CleanCoreUse, model: boolean): z.infer<typeof Use> {
  const v = advisor.useView(u, model);
  return { ...v, why: REASON_TEXT[u.reason] };
}

function objectView(v: ObjectView): z.infer<typeof ObjectLevels> {
  return { ...v, uses: v.uses.map((u) => ({ ...u, why: REASON_TEXT[u.reason] })) };
}

const rollupView = (r: Rollup): z.infer<typeof RollupView> => ({ ...r });

export function mountCleanCore(
  app: App,
  platform: Platform,
  land: LandscapeSource,
  deps: CleanCoreApiDeps,
): void {
  const now = deps.now ?? (() => new Date());

  const advisorOf = (): CleanCore => {
    if (!deps.advisor)
      throw new ServiceError(
        503,
        "SAP's Cloudification Repository isn't loaded on this server: build data/catalog with pnpm ingest",
        "no_catalog",
      );
    return deps.advisor;
  };

  const systemOf = (L: Landscape, asked: string | undefined): string => {
    const t =
      asked ?? (L.systems.find((s) => s.role === "PRD") ?? L.systems[L.systems.length - 1])?.sid ?? "";
    if (!L.systems.some((s) => s.sid === t)) throw new ServiceError(404, `unknown system ${t}`, "not_found");
    return t;
  };

  /** The system's code must be loaded; a freshly started server loads it for about a minute. */
  const loaded = async (sid: string) => {
    if (!(await land.readyWithin(sid, 250)))
      throw new ServiceError(503, `${sid}'s code is still loading: ask again in a few seconds`, "loading");
  };

  const objectKey = (idx: LandscapeIndex, name: string): string => {
    const asked = decodeURIComponent(name).toUpperCase();
    if (asked.includes(":")) {
      if (!idx.objects.has(asked)) throw new ServiceError(404, `unknown object ${asked}`, "not_found");
      return asked;
    }
    const hits = [...idx.objects.keys()].filter((k) => k.slice(5) === asked && isCodeKey(k));
    if (hits.length === 0) throw new ServiceError(404, `no code object is named ${asked}`, "not_found");
    if (hits.length > 1)
      throw new ServiceError(
        400,
        `${asked} names ${hits.join(", ")}: give the type too, such as ${hits[0]}`,
        "ambiguous",
      );
    return hits[0] as string;
  };

  const sarif = (objects: ObjectCleanCore[], advisor: CleanCore) =>
    new Response(
      JSON.stringify(
        cleanCoreSarif(objects, { version: deps.version, catalogCommit: advisor.commit }),
        null,
        2,
      ),
      {
        status: 200,
        headers: { "content-type": "application/sarif+json", "cache-control": "private, no-store" },
      },
    );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/clean-core",
      tags: ["clean core"],
      summary: "A system's clean-core levels: the rollup and each package's, worst first",
      request: { query: SystemQuery },
      responses: { 200: json(SystemLevels, "The levels"), ...errors },
    }),
    async (c) => {
      requirePermission(principalOf(c), "changes:read");
      const advisor = advisorOf();
      const idx = land.index();
      const sid = systemOf(idx.landscape, c.req.valid("query").system);
      await loaded(sid);
      const r = advisor.system(idx, sid);
      return c.json(
        {
          system: sid,
          catalog: { commit: advisor.commit ?? null, entries: catalogSize(advisor) },
          rollup: rollupView(r.rollup),
          packages: r.packages,
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/clean-core/trend",
      tags: ["clean core"],
      summary: "Objects at each level month by month, for a system or one package",
      description:
        "Grades every version the system has had, once, in the background: `pending` until that's done (a few minutes for the replayed history), then the months.",
      request: {
        query: SystemQuery.extend({
          package: z.string().max(40).optional(),
          months: z.coerce.number().int().min(1).max(120).optional(),
        }),
      },
      responses: { 200: json(Trend, "The trend, or how far grading the history has got"), ...errors },
    }),
    (c) => {
      requirePermission(principalOf(c), "changes:read");
      const advisor = advisorOf();
      const idx = land.index();
      const q = c.req.valid("query");
      const sid = systemOf(idx.landscape, q.system);
      return c.json(
        advisor.trend(idx, sid, land.history, { package: q.package, months: q.months ?? 24 }),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/clean-core/changes",
      tags: ["clean core"],
      summary: "The levels of up to 100 changes as each ships to a target, for a list of changes",
      request: {
        query: z.object({
          target: z.string().max(10).optional(),
          ids: z
            .string()
            .min(1)
            .max(4100)
            .openapi({ example: "K4DK900231,K4DK900592", description: "Comma-separated, at most 100" }),
        }),
      },
      responses: { 200: json(ChangesLevels, "Each known change's levels"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const advisor = advisorOf();
      const idx = land.index();
      const q = c.req.valid("query");
      const ids = [...new Set(q.ids.split(",").map((s) => s.trim().toUpperCase()))].filter(Boolean);
      if (ids.length > 100) throw new ServiceError(400, "ask for at most 100 changes at a time", "too_many");
      const target = systemOf(idx.landscape, q.target);
      await loaded(target);
      const levels = ids
        .filter((id) => idx.transports.has(id))
        .map((id) => {
          const r = advisor.change(idx, id, target);
          return { id, level: r.level, introduced: r.introduced };
        });
      return c.json({ target, levels }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/objects/{name}/clean-core",
      tags: ["clean core"],
      summary: "One object's uses of SAP objects in a system, each with its level and successors",
      request: {
        params: z.object({
          name: z.string().min(1).max(80).describe("TYPE:NAME, or a name only one code object has"),
        }),
        query: SystemQuery.extend({ format: Format }),
      },
      responses: { 200: json(ObjectLevels, "The object's levels"), ...errors },
    }),
    async (c) => {
      requirePermission(principalOf(c), "changes:read");
      const advisor = advisorOf();
      const idx = land.index();
      const q = c.req.valid("query");
      const sid = systemOf(idx.landscape, q.system);
      const key = objectKey(idx, c.req.valid("param").name);
      await loaded(sid);
      const r = advisor.object(idx, sid, key);
      if (q.format === "sarif") return sarif([r], advisor) as never;
      return c.json(objectView(advisor.view(idx, r, false)), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/packages/{name}/clean-core",
      tags: ["clean core"],
      summary: "A package's code objects in a system with their levels, and the rollup",
      request: {
        params: z.object({ name: z.string().min(1).max(40) }),
        query: SystemQuery.extend({ format: Format }),
      },
      responses: { 200: json(PackageLevels, "The package's levels"), ...errors },
    }),
    async (c) => {
      requirePermission(principalOf(c), "changes:read");
      const advisor = advisorOf();
      const idx = land.index();
      const q = c.req.valid("query");
      const sid = systemOf(idx.landscape, q.system);
      await loaded(sid);
      const pkg = decodeURIComponent(c.req.valid("param").name).toUpperCase();
      const r = advisor.package(idx, sid, pkg);
      if (q.format === "sarif") return sarif(r.objects, advisor) as never;
      return c.json(
        {
          system: sid,
          package: pkg,
          rollup: rollupView(r.rollup),
          objects: r.objects.map((o) => {
            const counts = { A: 0, B: 0, C: 0, D: 0 };
            for (const u of o.uses) counts[u.level]++;
            return {
              key: o.key,
              level: o.level,
              cloud: o.cloud,
              uses: o.uses.length,
              counts,
              worst: o.uses.slice(0, 3).map((u) => useView(advisor, u, false)),
            };
          }),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/changes/{id}/clean-core",
      tags: ["clean core"],
      summary: "A change's objects as it ships them to a target: their levels and the uses it adds",
      request: {
        params: z.object({ id: z.string().min(1).max(40) }),
        query: z.object({ target: z.string().max(10).optional(), format: Format }),
      },
      responses: { 200: json(ChangeLevels, "The change's levels"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const advisor = advisorOf();
      const idx = land.index();
      const q = c.req.valid("query");
      const target = systemOf(idx.landscape, q.target);
      await loaded(target);
      const r = advisor.change(idx, c.req.valid("param").id, target);
      if (q.format === "sarif") return sarif(r.objects, advisor) as never;
      const model = Boolean(deps.router) || (await platform.routers.get(p.workspace.id)) !== undefined;
      return c.json(
        {
          ...r,
          objects: r.objects.map((o) => ({
            ...objectView(advisor.view(idx, o, model)),
            before: o.before,
            introduced: o.introduced,
            introducedLevel: o.introducedLevel,
          })),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/changes/{id}/clean-core/fix",
      tags: ["clean core"],
      summary: "A fix for one use in one of the change's objects, checked with abaplint before it's shown",
      description:
        "Rules rewrite an ABAP SQL read of an SAP table to its released successor view; other uses need the workspace's model. A patch is `verified` only when abaplint finds nothing new with it in the target and the object uses the SAP object less; otherwise it's `rejected` with the reason, and never shown as a fix.",
      request: {
        params: z.object({ id: z.string().min(1).max(40) }),
        query: z.object({ target: z.string().max(10).optional() }),
        body: {
          content: {
            "application/json": {
              schema: z.object({
                object: z.string().min(1).max(80),
                use: z.string().min(1).max(100).describe("The use's id (`TABL:BSEG|r`) or its SAP object"),
              }),
            },
          },
          required: true,
        },
      },
      responses: { 200: json(Fix, "The fix, why there is none, or why it was rejected"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "reviews:write");
      const advisor = advisorOf();
      const idx = land.index();
      const target = systemOf(idx.landscape, c.req.valid("query").target);
      await loaded(target);
      const body = c.req.valid("json");
      const ask = {
        idx,
        advisor,
        change: c.req.valid("param").id,
        target,
        object: body.object.toUpperCase(),
        use: body.use,
      };
      const first = await suggestFix(ask);
      if (first.status !== "none" || !first.modelMay) return c.json(first, 200);
      // No rule fits: the workspace's own model, else the shared one within the AI quota (handed
      // back when the model is never asked).
      const ws = p.workspace;
      let model: FixModel | undefined;
      let release: (() => Promise<void>) | undefined;
      let noModel: string | undefined;
      const own = await platform.routers.get(ws.id);
      if (own) model = routerFixModel(own.router, ws);
      else if (deps.router) {
        const r = await reserveSharedAi(platform.db, ws, now());
        if (r.ok) {
          model = routerFixModel(deps.router, ws);
          release = r.release;
        } else
          noModel = `the rules can't write this fix, and this workspace's ${r.allowance.limit} AI runs for today are used; they come back at 00:00 UTC`;
      }
      if (!model) return c.json(noModel ? { ...first, reason: noModel } : first, 200);
      let asked = false;
      try {
        const fix = await suggestFix({
          ...ask,
          model: async (req) => {
            asked = true;
            return model(req);
          },
        });
        return c.json(fix, 200);
      } finally {
        if (!asked) await release?.();
      }
    },
  );
}

function catalogSize(advisor: CleanCore): number {
  const size = (advisor.catalog as { size?: unknown }).size;
  return typeof size === "number" ? size : 0;
}
