import { createRoute, z } from "@hono/zod-openapi";
import { riskFeatures } from "@triage/core";
import type { LandscapeSource } from "@triage/ingest";
import {
  actorOf,
  incidentMemory,
  ingestSignals,
  listIncidents,
  recordRisk,
  requirePermission,
  rootCause,
  ServiceError,
} from "@triage/services";
import { bodyLimit } from "hono/body-limit";
import type { CleanCoreApiDeps } from "./cleancore";
import { type App, type Platform, principalOf } from "./platform";

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = z.object({ error: z.string() });
const errors = {
  400: json(error, "Invalid input"),
  401: json(error, "Sign in"),
  403: json(error, "Not allowed"),
  404: json(error, "Unknown resource"),
  409: json(error, "Conflicting hour"),
  503: json(error, "ML service unavailable"),
};
const bucket = z.int().min(0).max(359);
const window = z.object({
  peak: bucket,
  offset: bucket,
  before: z.number(),
  after: z.number(),
  z: z.number(),
  expected: z.number(),
  observed: z.int(),
});
const analysis = z.object({
  anomaly: z.boolean(),
  peak: window.nullable(),
  windows: z.array(window).max(24),
});
const signal = z.strictObject({
  system: z.string().min(1).max(30),
  program: z.string().regex(/^[A-Z0-9_/]{1,80}$/),
  kind: z.enum(["ST22", "SM21"]),
  code: z.string().regex(/^[A-Z0-9_]{1,80}$/),
  line: z.int().positive().optional(),
  start: z.iso.datetime(),
  counts: z.array(z.int().min(0).max(1000000)).min(73).max(360),
});
const probability = z.number().min(0).max(1);
const score = z.object({
  version: z.string().max(64),
  p: probability,
  lower: probability,
  upper: probability,
  drivers: z
    .array(z.object({ feature: z.string(), value: z.number(), label: z.string(), contribution: z.number() }))
    .max(10),
  metrics: z.record(z.string(), z.number()),
});
const tags = ["incidents"];
const incident = z.object({
  id: z.uuid(),
  program: z.string(),
  system: z.string(),
  summary: z.string(),
  hour: z.string(),
  kind: z.string(),
  detail: z.unknown(),
});
const reason = z.object({
  ref: z.string(),
  releaseId: z.uuid(),
  id: z.uuid(),
  object: z.string(),
  line: z.int(),
  votes: z.int(),
  exact: z.boolean(),
  minutes: z.int(),
  reason: z.string(),
  at: z.string(),
});
export function mountIncidents(
  app: App,
  platform: Platform,
  land: LandscapeSource,
  advisor?: CleanCoreApiDeps["advisor"],
) {
  const now = () => platform.now?.() ?? new Date();
  async function ml<T extends z.ZodType>(path: string, payload: unknown, schema: T): Promise<z.output<T>> {
    const base = platform.env?.ML_URL ?? (platform.env === process.env ? "http://localhost:8042" : undefined);
    if (!base)
      throw new ServiceError(503, "Configure ML_URL for incident detection and risk scores", "unavailable");
    try {
      const res = await fetch(new URL("/v1/" + path, base), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12000),
        redirect: "error",
      });
      if (res.ok) return schema.parse(await res.json());
    } catch {
      /* Do not expose upstream response bodies or request content. */
    }
    throw new ServiceError(503, "ML service unavailable or invalid response", "unavailable");
  }
  app.use("/v1/signals", bodyLimit({ maxSize: 32768 }));
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/signals",
      tags,
      summary: "Analyze contiguous hourly program counts",
      request: { body: { required: true, ...json(signal, "UTC hourly observations") } },
      responses: {
        ...errors,
        200: json(
          z.object({
            incidentId: z.uuid().nullable(),
            analysis,
            comparisons: z.array(z.object({ ref: z.string(), releaseId: z.uuid(), offset: bucket })),
          }),
          "Comparison windows",
        ),
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "signals:write");
      const input = c.req.valid("json");
      if (!land.index().systems.has(input.system)) throw new ServiceError(404, "Unknown system", "not_found");
      await land.prepare(input.system);
      const result = await ingestSignals(
        platform.db,
        p.workspace.id,
        actorOf(p),
        land.index(),
        input,
        (offsets) => ml("anomalies", { counts: input.counts, offsets }, analysis),
        now(),
      );
      return c.json(result, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/incidents",
      tags,
      summary: "Newest detected incidents in the workspace",
      request: { query: z.object({ search: z.string().max(120).optional() }) },
      responses: {
        ...errors,
        200: json(
          z.object({ items: z.array(incident), canIngest: z.boolean(), demo: z.boolean() }),
          "Recent incidents",
        ),
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      const items = await listIncidents(platform.db, p.workspace.id, undefined, c.req.valid("query").search);
      return c.json(
        {
          items: items.map((r) => ({ ...r, hour: r.hour.toISOString() })),
          demo: p.workspace.demo,
          canIngest: p.permissions.has("signals:write"),
        },
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/incidents/{id}/root-cause",
      tags,
      summary: "Rank candidate deployments and propose a recovery",
      request: { params: z.object({ id: z.uuid() }) },
      responses: {
        ...errors,
        200: json(
          incident.extend({
            candidates: z.array(reason),
            rollback: z.uuid().nullable(),
            proposal: z.string(),
            canRollback: z.boolean(),
          }),
          "Incident evidence",
        ),
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      const item = await rootCause(platform.db, p.workspace.id, c.req.valid("param").id);
      return c.json(
        { ...item, canRollback: p.kind !== "token" && p.permissions.has("releases:deploy") },
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/changes/{id}/risk",
      tags,
      summary: "Calibrated defect risk, SHAP, SAP context and incident history",
      request: { params: z.object({ id: z.string() }), query: z.object({ target: z.string() }) },
      responses: {
        ...errors,
        200: json(score.extend({ context: z.unknown(), similar: z.array(z.unknown()) }), "Risk estimate"),
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const idx = land.index(),
        t = idx.transports.get(c.req.valid("param").id),
        target = c.req.valid("query").target;
      if (!t || !idx.systems.has(target))
        throw new ServiceError(404, "Unknown change or system", "not_found");
      await land.prepare(target);
      const levels = advisor
        ? [...advisor.policyLevels(idx, t.id, target).values()].flatMap((x) => (x.level ? [x.level] : []))
        : [];
      const input = riskFeatures(idx, t, target, levels, now().getTime());
      const output = await ml("risk", { features: input.features }, score);
      if (output.lower > output.p || output.p > output.upper)
        throw new ServiceError(503, "Invalid risk bounds", "unavailable");
      await recordRisk(platform.db, p.workspace.id, t.id, target, input, output);
      const similar = p.permissions.has("releases:read")
        ? await incidentMemory(platform.db, p.workspace.id).search(t.items.map((i) => i.key).join(" "), 3)
        : [];
      return c.json({ ...output, context: input.context, similar }, 200);
    },
  );
}
