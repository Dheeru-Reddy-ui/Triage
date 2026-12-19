import { createRoute, z } from "@hono/zod-openapi";
import {
  activatePolicy,
  actorOf,
  createPolicy,
  getDecision,
  getPolicy,
  listBacktests,
  listDecisions,
  listPolicyVersions,
  type PolicyContext,
  type PolicyEngine,
  type Principal,
  policyPack,
  requirePermission,
  retirePolicy,
  runBacktest,
  testPolicy,
} from "@triage/services";
import { type App, type Platform, principalOf } from "./platform";

/**
 * The release policy (plan P9, API G.3, ADR-025): the pack a workspace runs (the built-in Rego with
 * its active versions over it), new versions as drafts with the pack's tests run, activation and
 * retirement, a backtest of a draft over the last 90 days' decisions, and the decisions themselves.
 * Anyone in the workspace reads it; only admins change it.
 */

export interface PolicyApiDeps {
  engine: PolicyEngine;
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
  409: problem("Conflict: the tests fail, or the version is already in that state"),
} as const;
const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const body = <T extends z.ZodType>(schema: T) => ({
  body: { content: { "application/json": { schema } }, required: true },
});
const IdParam = z.object({ id: z.uuid() });

const Problems = z.array(
  z.object({
    file: z.string().optional(),
    line: z.number().int().optional(),
    col: z.number().int().optional(),
    message: z.string(),
  }),
);
const Tests = z
  .looseObject({
    ok: z.boolean(),
    passed: z.number().int(),
    failed: z.number().int(),
    skipped: z.number().int(),
    durationMs: z.number(),
    problems: Problems,
  })
  .openapi("PolicyTests");
const Version = z
  .looseObject({
    id: z.string(),
    path: z.string(),
    version: z.number().int(),
    status: z.enum(["draft", "active", "retired"]),
    sourceHash: z.string(),
    message: z.string().nullable(),
    tests: Tests.nullable(),
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    source: z.string().optional(),
  })
  .openapi("PolicyVersion");
const Finding = z.looseObject({
  control: z.string(),
  rule: z.string(),
  message: z.string(),
  subject: z.string().optional(),
});
const Decision = z
  .looseObject({
    id: z.string(),
    releaseId: z.string().nullable(),
    point: z.string(),
    stageId: z.string().nullable(),
    actor: z.string().nullable(),
    allow: z.boolean(),
    deny: z.array(Finding),
    warn: z.array(Finding),
    packHash: z.string(),
    createdAt: z.string(),
  })
  .openapi("PolicyDecision");
const Backtest = z
  .looseObject({
    id: z.string(),
    fromAt: z.string(),
    toAt: z.string(),
    packHash: z.string(),
    decisions: z.number().int(),
    denied: z.number().int(),
    newlyDenied: z.number().int(),
    newlyAllowed: z.number().int(),
    errors: z.number().int(),
    durationMs: z.number().int(),
    byRule: z.record(z.string(), z.object({ deny: z.number().int(), warn: z.number().int() })),
    samples: z.array(z.looseObject({ decisionId: z.string() })),
  })
  .openapi("PolicyBacktest");

const editor = (p: Principal) => {
  const a = actorOf(p);
  return { type: a.actorType, id: a.actorId, name: a.actorName ?? "someone" };
};

export function mountPolicies(app: App, platform: Platform, deps: PolicyApiDeps): void {
  const ctx: PolicyContext = {
    db: platform.db,
    engine: deps.engine,
    now: () => platform.now?.() ?? new Date(),
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/policies",
      tags: ["policies"],
      summary: "The release policy this workspace runs: every file, where it comes from, the drafts",
      responses: {
        200: json(
          z
            .looseObject({
              hash: z.string().nullable(),
              problem: z.string().nullable(),
              controls: z.record(z.string(), z.string()),
              files: z.array(
                z.object({
                  path: z.string(),
                  test: z.boolean(),
                  builtin: z.boolean(),
                  policyId: z.string().nullable(),
                  version: z.number().int().nullable(),
                  source: z.string(),
                }),
              ),
              drafts: z.array(z.looseObject({ id: z.string(), path: z.string(), version: z.number().int() })),
            })
            .openapi("PolicyPack"),
          "The pack",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:read");
      return c.json(await policyPack(ctx, p.workspace.id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/policies/versions",
      tags: ["policies"],
      summary: "Every version of the pack's files, or of one file, newest first",
      request: { query: z.object({ path: z.string().max(200).optional() }) },
      responses: { 200: json(z.object({ versions: z.array(Version) }), "Versions"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:read");
      const versions = await listPolicyVersions(ctx, p.workspace.id, c.req.valid("query").path);
      return c.json({ versions }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/policies",
      tags: ["policies"],
      summary: "Save a new version of a pack file as a draft; the pack's tests run against it",
      request: {
        ...body(
          z
            .object({
              path: z.string().max(200),
              source: z.string().max(256 * 1024),
              message: z.string().max(500).optional(),
            })
            .openapi("NewPolicyVersion"),
        ),
      },
      responses: { 201: json(Version, "Saved as a draft, with its test results"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:write");
      return c.json(await createPolicy(ctx, p.workspace.id, editor(p), c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/policies/decisions",
      tags: ["policies"],
      summary: "The policy's decisions, newest first: who, where, the answer and why",
      request: {
        query: z.object({
          releaseId: z.uuid().optional(),
          allow: z.enum(["true", "false"]).optional(),
          before: z.uuid().optional(),
          limit: z.coerce.number().int().min(1).max(200).optional(),
        }),
      },
      responses: {
        200: json(z.object({ decisions: z.array(Decision), next: z.string().nullable() }), "Decisions"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:read");
      const q = c.req.valid("query");
      return c.json(
        await listDecisions(ctx, p.workspace.id, {
          releaseId: q.releaseId,
          allow: q.allow === undefined ? undefined : q.allow === "true",
          before: q.before,
          limit: q.limit,
        }),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/policies/decisions/{id}",
      tags: ["policies"],
      summary: "One decision with the input it was made on and the pack that made it",
      request: { params: IdParam },
      responses: {
        200: json(Decision.extend({ input: z.unknown(), inputHash: z.string() }), "The decision"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:read");
      return c.json(await getDecision(ctx, p.workspace.id, c.req.valid("param").id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/policies/backtests",
      tags: ["policies"],
      summary: "Recent backtests, newest first",
      responses: { 200: json(z.object({ backtests: z.array(Backtest) }), "Backtests"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:read");
      return c.json({ backtests: await listBacktests(ctx, p.workspace.id) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/policies/{id}",
      tags: ["policies"],
      summary: "One version of a pack file, with its source and test results",
      request: { params: IdParam },
      responses: { 200: json(Version, "The version"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:read");
      return c.json(await getPolicy(ctx, p.workspace.id, c.req.valid("param").id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/policies/{id}/test",
      tags: ["policies"],
      summary: "Run the pack's tests with this version in place (a filter picks tests by name)",
      request: { params: IdParam, ...body(z.object({ filter: z.string().max(200).optional() })) },
      responses: {
        200: json(
          Tests.extend({
            results: z.array(
              z.looseObject({
                package: z.string(),
                name: z.string(),
                pass: z.boolean(),
                skipped: z.boolean(),
                error: z.string().optional(),
              }),
            ),
          }),
          "The test report",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:read");
      const r = await testPolicy(ctx, p.workspace.id, c.req.valid("param").id, c.req.valid("json").filter);
      return c.json({ ...r, results: r.results.map(({ prints: _p, ...t }) => t) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/policies/{id}/activate",
      tags: ["policies"],
      summary: "Make this version the one the pack runs, if the pack's tests pass with it",
      request: { params: IdParam },
      responses: {
        200: json(
          z.object({
            id: z.string(),
            path: z.string(),
            version: z.number().int(),
            status: z.literal("active"),
            packHash: z.string(),
          }),
          "Active",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:write");
      return c.json(await activatePolicy(ctx, p.workspace.id, editor(p), c.req.valid("param").id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/policies/{id}/retire",
      tags: ["policies"],
      summary: "Retire the active version: a built-in file reads as shipped again",
      request: { params: IdParam },
      responses: {
        200: json(
          z.object({
            id: z.string(),
            path: z.string(),
            version: z.number().int(),
            status: z.literal("retired"),
            packHash: z.string(),
          }),
          "Retired",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:write");
      return c.json(await retirePolicy(ctx, p.workspace.id, editor(p), c.req.valid("param").id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/policies/{id}/backtest",
      tags: ["policies"],
      summary: "Replay the last 90 days' decisions (or `days`) with this version in place",
      request: { params: IdParam, ...body(z.object({ days: z.number().int().min(1).max(366).optional() })) },
      responses: { 201: json(Backtest, "What would change"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "policies:write");
      const r = await runBacktest(ctx, p.workspace.id, editor(p), c.req.valid("param").id, {
        days: c.req.valid("json").days,
      });
      return c.json(r, 201);
    },
  );
}
