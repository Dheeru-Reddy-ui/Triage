import { createRoute, z } from "@hono/zod-openapi";
import { type Landscape, reviewIntegration } from "@triage/core";
import type { LandscapeSource } from "@triage/ingest";
import {
  actorOf,
  artifactHistory,
  type BusinessChange as BusinessChangeModel,
  businessChangeOf,
  businessChangeReadiness,
  businessChanges,
  iflowView,
  integrationArtifacts,
  latestReviews,
  packageDiff,
  parameterValues,
  requirePermission,
  ServiceError,
  setParameter,
  withParameters,
} from "@triage/services";
import { type App, type Platform, principalOf } from "./platform";

/**
 * Integration Suite and BTP governance (plan P11, M6, ADR-029): the iFlows, MTAs and OData contracts
 * in the landscape and what each stage runs, the parameter manager, business changes with their
 * readiness for a stage, and each package's deploys with the backups a rollback restores.
 */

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
} as const;
const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const Decision = z.enum(["PASS", "WARN", "BLOCK"]);
const TargetQuery = z.object({
  target: z
    .string()
    .max(10)
    .optional()
    .openapi({ description: "A system; production by default", example: "K4P" }),
});

const ArtifactRef = z.object({
  kind: z.enum(["cpi_package", "mta_archive"]),
  ref: z.string(),
  version: z.string().optional(),
});
const ArtifactChange = z
  .object({
    id: z.string(),
    kind: z.enum(["transport", "iflow", "mta"]),
    ticket: z.string().optional(),
    description: z.string(),
    author: z.string(),
    status: z.string(),
    v: z.int(),
    version: z.string().optional(),
    artifact: ArtifactRef.optional(),
    decision: Decision.optional().describe(
      "The integration review for the target, with this workspace's parameter values",
    ),
  })
  .openapi("IntegrationChange");
const Artifact = z
  .object({
    key: z.string().openapi({ example: "IFLW:Pricing_Replication" }),
    type: z.enum(["IFLW", "MTAR", "EDMX"]),
    id: z.string(),
    name: z.string(),
    package: z.string().optional(),
    versions: z.array(z.object({ v: z.int(), version: z.string().optional() })),
    stages: z.array(
      z.object({
        system: z.string(),
        role: z.string(),
        v: z.int().optional(),
        version: z.string().optional(),
      }),
    ),
    changes: z.array(ArtifactChange),
  })
  .openapi("IntegrationArtifact");

const Member = z.object({
  change: z.string(),
  kind: z.enum(["transport", "iflow", "mta"]),
  description: z.string(),
  author: z.string(),
  status: z.string(),
  item: z.object({
    kind: z.enum(["transport", "cpi_package", "mta_archive"]),
    ref: z.string(),
    version: z.string().optional(),
  }),
  objects: z.array(z.string()),
  decision: Decision.optional(),
  reviewId: z.string().optional(),
  reviewedAt: z.string().optional(),
  findings: z.int(),
  blockers: z.array(z.string()),
});
const BusinessChange = z
  .object({
    id: z.string().describe("The ticket"),
    title: z.string(),
    target: z.string(),
    decision: Decision.optional().describe("Absent while a transport waits for its review"),
    ready: z.boolean(),
    counts: z.object({ transport: z.int(), iflow: z.int(), mta: z.int() }),
    members: z.array(Member),
  })
  .openapi("BusinessChange");

const Overview = z
  .object({
    about: z.string(),
    target: z.string(),
    systems: z.array(z.object({ sid: z.string(), role: z.string() })),
    artifacts: z.array(Artifact),
    businessChanges: z.array(BusinessChange),
  })
  .openapi("IntegrationOverview");

const Finding = z
  .object({
    check: z.string(),
    rule: z.string().optional(),
    severity: z.enum(["BLOCK", "WARN", "INFO"]),
    object: z.string().optional(),
    ref: z.string().optional(),
    line: z.int().optional(),
    message: z.string(),
    excerpt: z.string().optional(),
  })
  .passthrough();
const Cell = z.object({
  system: z.string(),
  role: z.string(),
  value: z.string().optional(),
  source: z.enum(["manager", "environment", "archive", "placeholder", "none"]),
  updatedByName: z.string().nullable().optional(),
  updatedAt: z.string().optional(),
  issue: z.object({ problem: z.string(), message: z.string(), required: z.boolean().optional() }).optional(),
});
const IflowDetail = z
  .object({
    artifact: Artifact,
    v: z.int(),
    version: z.string(),
    name: z.string(),
    change: ArtifactChange.optional(),
    adapters: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        direction: z.enum(["sender", "receiver"]),
        participant: z.string(),
        version: z.string().optional(),
        address: z.string().optional(),
        endpoints: z.array(z.object({ system: z.string(), value: z.string().optional() })),
      }),
    ),
    steps: z.int(),
    scripts: z.array(z.string()),
    mappings: z.array(z.string()),
    parameters: z.array(
      z.object({
        name: z.string(),
        kind: z.string(),
        usedIn: z.array(z.string()),
        shipped: z.string().optional(),
        cells: z.array(Cell),
      }),
    ),
    drift: z.array(
      z.object({
        name: z.string(),
        kind: z.string(),
        environment: z.string(),
        other: z.string().optional(),
        value: z.string().optional(),
        deployed: z.string().optional(),
        message: z.string(),
      }),
    ),
    diff: z
      .object({
        system: z.string(),
        from: z.int(),
        to: z.int(),
        changes: z.array(z.record(z.string(), z.unknown())),
      })
      .optional(),
    target: z.string(),
    review: z
      .object({ change: z.string(), target: z.string(), decision: Decision, findings: z.array(Finding) })
      .optional()
      .describe("The change's integration review for the target, with this workspace's parameter values"),
  })
  .openapi("IflowDetail");

const SetParameter = z
  .object({
    system: z.string().min(1).max(10).openapi({ example: "K4P" }),
    key: z.string().min(1).max(200).openapi({ example: "PricingEndpoint" }),
    value: z
      .string()
      .max(2000)
      .nullable()
      .describe("The stage's value; null goes back to what the stage's tenant holds")
      .openapi({ example: "https://pricing.kestrel.internal/api/prices" }),
  })
  .openapi("SetParameter");

const Deploy = z.object({
  id: z.string(),
  releaseId: z.string(),
  system: z.string(),
  version: z.string().nullable(),
  status: z.string(),
  message: z.string().nullable(),
  deployedAt: z.string(),
  rolledBackAt: z.string().nullable(),
  backup: z
    .object({
      id: z.string(),
      version: z.string(),
      system: z.string(),
      hash: z.string(),
      createdAt: z.string(),
      objects: z.array(z.string()),
    })
    .passthrough()
    .optional(),
});
const History = z
  .object({
    kind: z.enum(["cpi_package", "mta_archive"]),
    ref: z.string(),
    deploys: z.array(Deploy),
    diff: z
      .array(z.object({ key: z.string(), changes: z.array(z.record(z.string(), z.unknown())) }))
      .optional()
      .describe("With from and to: the semantic diff of two versions of a CPI package, iFlow by iFlow"),
  })
  .openapi("ArtifactHistory");

export function mountIntegration(app: App, platform: Platform, land: LandscapeSource): void {
  const targetOf = (L: Landscape, asked: string | undefined): string => {
    const t = asked ?? (L.systems.find((s) => s.role === "PRD") ?? L.systems.at(-1))?.sid ?? "";
    if (!L.systems.some((s) => s.sid === t)) throw new ServiceError(404, `unknown system ${t}`, "not_found");
    return t;
  };

  /** The landscape with this workspace's parameter values, and the values. */
  const withValues = async (workspaceId: string, iflow?: string) => {
    const values = await parameterValues(platform.db, workspaceId, iflow);
    return { L: withParameters(land.index().landscape, values), values };
  };

  const readiness = async (workspaceId: string, L: Landscape, target: string) => {
    const latest = new Map(
      (await latestReviews(platform.db, workspaceId, target)).map((r) => [
        r.change,
        { id: r.id, decision: r.decision, at: r.createdAt },
      ]),
    );
    return (bc: BusinessChangeModel) => businessChangeReadiness(L, bc, target, latest);
  };

  const detail = (
    L: Landscape,
    values: Awaited<ReturnType<typeof parameterValues>>,
    id: string,
    target: string,
  ) => {
    const view = iflowView(L, values, id, target);
    const change = view.change;
    const gate = change ? reviewIntegration(L, { change: change.id, target }) : undefined;
    return {
      ...view,
      target,
      ...(gate && change
        ? { review: { change: change.id, target, decision: gate.decision, findings: gate.findings } }
        : {}),
    };
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/integration",
      tags: ["integration"],
      summary: "iFlows, MTAs and OData contracts, what each stage runs, and business changes",
      request: { query: TargetQuery },
      responses: { 200: json(Overview, "The overview"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const { L } = await withValues(p.workspace.id);
      const target = targetOf(L, c.req.valid("query").target);
      const decide = (change: string) => reviewIntegration(L, { change, target }).decision;
      const ready = await readiness(p.workspace.id, L, target);
      return c.json(
        {
          about: land.about,
          target,
          systems: L.systems.map((s) => ({ sid: s.sid, role: s.role })),
          artifacts: integrationArtifacts(L).map((a) => ({
            ...a,
            changes: a.changes.map((ch) =>
              ch.kind === "transport" && !ch.artifact ? ch : { ...ch, decision: decide(ch.id) },
            ),
          })),
          businessChanges: businessChanges(L).map(ready),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/integration/iflows/{id}",
      tags: ["integration"],
      summary:
        "One iFlow: adapters, parameters per stage with their problems and drift, and its change's review",
      request: { params: z.object({ id: z.string().min(1).max(200) }), query: TargetQuery },
      responses: { 200: json(IflowDetail, "The iFlow"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const id = c.req.valid("param").id;
      const { L, values } = await withValues(p.workspace.id, id);
      return c.json(detail(L, values, id, targetOf(L, c.req.valid("query").target)), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/v1/integration/iflows/{id}/parameters",
      tags: ["integration"],
      summary: "Set one externalized parameter for one stage in the parameter manager",
      description:
        "The value must be what the iFlow's properties expect: a URL for an endpoint, true or false for a switch, and for a credential the name of the security artifact that holds it, never the secret. Every review of the iFlow's package sees it. The change is in the audit log.",
      request: {
        params: z.object({ id: z.string().min(1).max(200) }),
        query: TargetQuery,
        body: { content: { "application/json": { schema: SetParameter } }, required: true },
      },
      responses: { 200: json(IflowDetail, "The iFlow with the new value"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:write");
      const id = c.req.valid("param").id;
      const body = c.req.valid("json");
      const a = actorOf(p);
      await setParameter(
        platform.db,
        p.workspace.id,
        { type: a.actorType, id: a.actorId, name: a.actorName },
        land.index().landscape,
        { iflow: id, system: body.system, key: body.key, value: body.value },
      );
      const { L, values } = await withValues(p.workspace.id, id);
      return c.json(detail(L, values, id, targetOf(L, c.req.valid("query").target)), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/integration/artifacts/{kind}/{ref}/history",
      tags: ["integration"],
      summary: "A CPI package's or MTA's deploys in this workspace, each with the backup it took",
      request: {
        params: z.object({ kind: z.enum(["cpi_package", "mta_archive"]), ref: z.string().min(1).max(200) }),
        query: z.object({
          from: z.string().max(40).optional().openapi({ example: "2.0.3" }),
          to: z.string().max(40).optional().openapi({ example: "2.1.0" }),
        }),
      },
      responses: { 200: json(History, "The deploys, newest first"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      const { kind, ref } = c.req.valid("param");
      const q = c.req.valid("query");
      const deploys = await artifactHistory(platform.db, p.workspace.id, kind, ref);
      const diff =
        kind === "cpi_package" && q.from && q.to
          ? packageDiff(land.index().landscape, ref, q.from, q.to)
          : undefined;
      return c.json({ kind, ref, deploys, ...(diff ? { diff } : {}) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/business-changes",
      tags: ["integration"],
      summary:
        "Business changes: the transports, iFlow packages and MTAs of one ticket, with their readiness",
      request: { query: TargetQuery },
      responses: {
        200: json(z.object({ target: z.string(), items: z.array(BusinessChange) }), "The business changes"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const { L } = await withValues(p.workspace.id);
      const target = targetOf(L, c.req.valid("query").target);
      const ready = await readiness(p.workspace.id, L, target);
      return c.json(
        {
          target,
          items: businessChanges(L).map(ready),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/changes/{id}/business-change",
      tags: ["integration"],
      summary: "The business change a change belongs to, with each member's decision for the target",
      request: { params: z.object({ id: z.string().min(1).max(40) }), query: TargetQuery },
      responses: { 200: json(BusinessChange, "The business change"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "changes:read");
      const { L } = await withValues(p.workspace.id);
      const id = c.req.valid("param").id;
      if (!L.transports.some((t) => t.id === id))
        throw new ServiceError(404, `unknown change ${id}`, "not_found");
      const target = targetOf(L, c.req.valid("query").target);
      const bc = businessChangeOf(L, id);
      if (!bc)
        throw new ServiceError(
          404,
          `${id} is in no business change: its ticket ships no other change, or no iFlow package or MTA`,
          "not_found",
        );
      return c.json((await readiness(p.workspace.id, L, target))(bc), 200);
    },
  );
}
