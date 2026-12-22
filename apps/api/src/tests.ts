import { createRoute, z } from "@hono/zod-openapi";
import { testImpact, unitSkeletons } from "@triage/core";
import { type LandscapeSource, parseTestReport } from "@triage/ingest";
import { actorOf, importReport, releaseTests, requirePermission, ServiceError } from "@triage/services";
import { bodyLimit } from "hono/body-limit";
import { type App, type Platform, principalOf } from "./platform";

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { "application/json": { schema } },
});
const problem = z.object({ error: z.string() });
const errors = {
  400: json(problem, "Invalid input"),
  401: json(problem, "Sign in"),
  403: json(problem, "Forbidden"),
  404: json(problem, "Not found"),
  409: json(problem, "Stale or closed release"),
  413: json(problem, "File too large"),
  503: json(problem, "Target unavailable"),
};
const tags = ["tests"];
const params = z.object({ id: z.string().min(1).max(200) });
const tests = z.array(
  z.object({
    id: z.string(),
    title: z.string(),
    kind: z.enum(["abap_unit", "business"]),
    path: z.array(z.string()),
    covers: z.array(z.string()),
  }),
);
const report = z.object({
  id: z.uuid(),
  digest: z.string(),
  format: z.string(),
  revision: z.int(),
  createdAt: z.string(),
  runs: z.array(z.object({ test: z.string(), result: z.enum(["passed", "failed", "skipped"]) })),
});
const request = z.strictObject({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z
    .string()
    .max(512)
    .regex(/^\/(?!\/)[\w./~-]*$/)
    .refine((s) => !s.split("/").includes("..")),
  body: z.string().max(32768),
});
const response = z.strictObject({ status: z.int().min(100).max(599), body: z.string().max(32768) });
const sample = z.strictObject({ request, response });

export function mountTests(app: App, platform: Platform, land: LandscapeSource) {
  const limit = bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: (c) => c.json({ error: "Payload exceeds 2 MiB" }, 413),
  });
  app.use("/v1/test-evidence", limit);
  app.use("/v1/changes/:id/regression-cases", limit);
  function change(id: string) {
    const t = land.index().transports.get(id);
    if (!t) throw new ServiceError(404, "No such change", "not_found");
    return t;
  }
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/changes/{id}/impacted-tests",
      tags,
      summary: "Minimum test suite, dependency paths and checked ABAP Unit scaffolds",
      request: { params, query: z.object({ target: z.string().optional() }) },
      responses: {
        ...errors,
        202: json(z.object({ pending: z.literal(true) }), "Target code is loading. Retry shortly."),
        200: json(
          z.object({
            target: z.string(),
            total: z.int(),
            tests,
            iflows: z.array(z.string()),
            skeletons: z.array(
              z.object({
                object: z.string(),
                method: z.string(),
                code: z.string(),
                issues: z.array(z.string()),
              }),
            ),
          }),
          "Impact",
        ),
      },
    }),
    async (c) => {
      requirePermission(principalOf(c), "changes:read");
      const t = change(c.req.valid("param").id);
      const idx = land.index();
      const target =
        c.req.valid("query").target ??
        idx.landscape.systems.find((s) => s.role === "PRD" && s.line === "N")?.sid;
      if (!target || !idx.systems.has(target)) throw new ServiceError(404, "Unknown target", "not_found");
      // Join the shared load, but don't hold a proxy connection through a cold git checkout.
      const ready = await Promise.race([
        land.prepare(target).then(
          () => "ready",
          () => "failed",
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 500)),
      ]);
      if (ready === "failed") throw new ServiceError(503, "Unable to load target code", "unavailable");
      if (ready === "pending") {
        c.header("Retry-After", "2");
        c.header("Cache-Control", "no-store");
        return c.json({ pending: true as const }, 202);
      }
      return c.json(
        {
          ...testImpact(idx, [t], target),
          skeletons: unitSkeletons(idx, t, target),
          iflows: t.items.filter((i) => i.key.startsWith("IFLW:")).map((i) => i.key),
        },
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/changes/{id}/regression-cases",
      tags,
      summary: "Generate exact status and body checks from sanitized CPI recordings",
      request: {
        params,
        body: body(z.strictObject({ iflow: z.string(), samples: z.array(sample).min(1).max(20) })),
      },
      responses: {
        ...errors,
        200: json(
          z.object({
            cases: z.array(z.object({ id: z.string(), iflow: z.string(), request, expect: response })),
          }),
          "Offline regression cases",
        ),
      },
    }),
    async (c) => {
      requirePermission(principalOf(c), "changes:read");
      const t = change(c.req.valid("param").id);
      const { iflow, samples } = c.req.valid("json");
      if (!iflow.startsWith("IFLW:") || !t.items.some((i) => i.key === iflow))
        throw new ServiceError(400, "Choose an iFlow from this change", "bad_request");
      const cases = samples.map(({ request, response }, n) => {
        if (
          /(?:authorization|bearer\s+|password|secret|api[_-]?key|access[_-]?token|cookie)/i.test(
            request.body + "\n" + response.body,
          )
        )
          throw new ServiceError(400, "Remove credentials before generating tests", "bad_request");
        return { id: t.id + "/" + iflow + "/" + (n + 1), iflow, request, expect: response };
      });
      c.header("Cache-Control", "no-store");
      return c.json({ cases }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/releases/{id}/tests",
      tags,
      summary: "Frozen suite and latest report",
      request: { params: z.object({ id: z.uuid() }) },
      responses: {
        ...errors,
        200: json(
          z.object({
            tracked: z.boolean(),
            closed: z.boolean(),
            tests,
            canImport: z.boolean(),
            report: report.nullable(),
            manifestHash: z.string().nullable(),
          }),
          "QA evidence",
        ),
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      const data = await releaseTests(platform.db, p.workspace.id, c.req.valid("param").id);
      c.header("Cache-Control", "no-store");
      return c.json({ ...data, canImport: !data.closed && p.permissions.has("tests:write") }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/test-evidence",
      tags,
      summary: "Import a complete report, replacing the prior revision for this manifest",
      request: {
        body: body(
          z.strictObject({
            releaseId: z.uuid(),
            manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
            format: z.enum(["csv", "junit"]),
            source: z.string().min(1).max(1048576),
            revision: z.int().nonnegative().default(0),
          }),
        ),
      },
      responses: { ...errors, 200: json(report, "Accepted report") },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "tests:write");
      const input = c.req.valid("json");
      let runs: ReturnType<typeof parseTestReport>;
      try {
        runs = parseTestReport(input.format, input.source);
      } catch (e) {
        throw new ServiceError(
          400,
          e instanceof Error && input.format === "csv"
            ? e.message
            : "Invalid test report. Use unique test IDs and valid outcomes.",
          "bad_request",
        );
      }
      return c.json(await importReport(platform.db, p.workspace.id, actorOf(p), { ...input, runs }), 200);
    },
  );
}
