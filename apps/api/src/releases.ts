import { createRoute, z } from "@hono/zod-openapi";
import {
  type Actor,
  type AuditVault,
  acceptProposal,
  actorOf,
  addFreeze,
  addItems,
  addWindow,
  approvalNeeds,
  approvalOptions,
  buildEvidencePack,
  type CalendarContext,
  calendarChanged,
  cancelRelease,
  checkEvidencePack,
  createRelease,
  decide,
  delegateApproval,
  evidenceBundle,
  evidenceDocument,
  evidenceFile,
  getEvidencePack,
  getRelease,
  hasFeature,
  type IntegrationsContext,
  linkSlackUser,
  listCalendar,
  listEvidencePacks,
  listIntegrations,
  listReleases,
  openApprovals,
  overrideStage,
  type PolicyEngine,
  type Principal,
  proposalWithin,
  type ReleaseContext,
  ROLES,
  readApprovalLink,
  releaseEvidence,
  removeCalendarEntry,
  removeIntegration,
  requirePermission,
  rollbackRelease,
  ServiceError,
  setEmail,
  setSlack,
  setTeams,
  slackAction,
  slackDecision,
  submitRelease,
  unlinkSlackUser,
  verifySlack,
  type WebAuthnSettings,
  type WorkflowClient,
  type WorkspaceContext,
} from "@triage/services";
import type { StageSpec } from "@triage/workflows/release";
import type { LandscapeSource } from "./landscape";
import { type App, type Platform, principalOf } from "./platform";

/**
 * Releases (plan P8, API G.3): build and submit a release, decide its approvals, override a block or
 * a window with a reason, delegate, cancel, roll back and download its evidence; the autopilot's
 * proposal; the change calendar; the approval channels; Slack's button presses; signed approval links.
 * The release workflow does the work: these routes check who may do what, record it and signal it.
 */

/** How long a request waits for the autopilot's proposal before answering 202. */
const PROPOSAL_WAIT_MS = 4000;

export interface ReleaseApiDeps {
  /** Starts and signals workflows: TRiage's engine, embedded or on a worker (ADR-023). */
  workflows: WorkflowClient;
  /** Signs and checks approval links. */
  linkKey: Buffer;
  /** TRiage's Slack app's signing secret: without it the interactions endpoint is off. */
  slackSigningSecret?: string | undefined;
  /** What the server can send with: TRiage's Slack app, a mail server. */
  server?: { slack: boolean; email: boolean } | undefined;
  /**
   * The release policy (P9): approvals and overrides go through it, and new releases get a policy
   * stage before production.
   */
  policy?: PolicyEngine | undefined;
  /** Passkey-signed approvals (P9): the web app's relying party id and origins. */
  webauthn?: WebAuthnSettings | undefined;
  /** TRiage's signing key: evidence packs (P9). */
  vault?: AuditVault | undefined;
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
  409: problem("Not now: the release or stage is in another state"),
} as const;
const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const body = <T extends z.ZodType>(schema: T) => ({
  body: { content: { "application/json": { schema } }, required: true },
});

const sid = z.string().regex(/^[A-Z0-9]{3}$/, "a three-character system id, e.g. K4P");
const role = z.enum(ROLES as unknown as [string, ...string[]]);
const stageId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "lowercase letters, digits and dashes");
const Stage = z
  .discriminatedUnion("kind", [
    z.object({ id: stageId, kind: z.literal("validate") }),
    z.object({ id: stageId, kind: z.literal("review"), target: sid }),
    z.object({ id: stageId, kind: z.literal("plan"), target: sid }),
    z.object({ id: stageId, kind: z.literal("simulate"), system: sid }),
    z.object({
      id: stageId,
      kind: z.literal("approval"),
      role,
      slaHours: z.number().positive().max(720),
      escalateTo: role,
    }),
    z.object({ id: stageId, kind: z.literal("window"), system: sid }),
    z.object({ id: stageId, kind: z.literal("deploy"), system: sid }),
    z.object({ id: stageId, kind: z.literal("verify"), system: sid }),
    z.object({
      id: stageId,
      kind: z.literal("post_review"),
      role,
      withinHours: z.number().positive().max(720),
      escalateTo: role,
    }),
  ])
  .openapi("ReleaseStage");
const Item = z
  .object({
    kind: z.enum(["transport", "cpi_package", "mta_archive"]),
    ref: z.string().min(1).max(80).openapi({ example: "K4DK900231" }),
    version: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .openapi({ description: "CPI packages and MTA archives: the version to deploy" }),
  })
  .openapi("ReleaseItem");
const NewRelease = z
  .object({
    name: z.string().min(1).max(120).openapi({ example: "Campaign pricing" }),
    kind: z.enum(["normal", "urgent"]).default("normal"),
    production: sid
      .optional()
      .openapi({ description: "The production system; the test system before it is found from the routes" }),
    items: z.array(Item).min(1).max(60),
    stages: z
      .array(Stage)
      .min(1)
      .max(30)
      .optional()
      .openapi({ description: "Omit for the standard route (normal or urgent)" }),
    plannedFor: z.iso.datetime().optional(),
    submit: z.boolean().default(true).openapi({ description: "false keeps it a draft, to add items first" }),
  })
  .openapi("NewRelease");

const Summary = z
  .looseObject({ id: z.string(), name: z.string(), kind: z.string(), status: z.string() })
  .openapi("ReleaseSummary");
const Detail = z
  .looseObject({
    id: z.string(),
    name: z.string(),
    kind: z.string(),
    status: z.string(),
    manifestHash: z.string().nullable(),
    stages: z.array(z.looseObject({ id: z.string(), kind: z.string(), status: z.string() })),
    items: z.array(z.looseObject({ id: z.string(), kind: z.string(), ref: z.string() })),
  })
  .openapi("Release", {
    description: "A release: its items, stages, approvals, overrides, deploys and the messages sent",
  });
const Evidence = z
  .looseObject({
    kind: z.enum(["triage.release-evidence/v1", "triage.release-evidence/v2"]),
    manifestHash: z.string().nullable(),
  })
  .openapi("ReleaseEvidence");
const PackFile = z.object({ path: z.string(), sha256: z.string(), bytes: z.number().int() });
const Pack = z
  .object({
    id: z.string(),
    releaseId: z.string(),
    manifestHash: z.string().nullable(),
    packHash: z
      .string()
      .openapi({ description: "SHA-256 of the pack's manifest.json, the document TRiage signs" }),
    keyId: z.string(),
    files: z.array(PackFile),
    bytes: z.number().int(),
    createdBy: z.string().nullable(),
    at: z.string(),
  })
  .openapi("EvidencePack");
const PackCheck = z
  .object({
    ok: z.boolean(),
    keyId: z.string(),
    trusted: z.boolean(),
    signatureValid: z.boolean(),
    packHashMatches: z.boolean(),
    files: z.array(z.object({ path: z.string(), ok: z.boolean() })),
  })
  .openapi("EvidencePackCheck");
const PACK_FILES = [
  "evidence.json",
  "evidence.pdf",
  "verify.mjs",
  "VERIFY.md",
  "public-key.pem",
  "manifest.json",
  "manifest.sig",
] as const;
const binary = (type: string, description: string) => ({
  content: { [type]: { schema: z.string().openapi({ type: "string", format: "binary" }) } },
  description,
});
const Accepted = z.object({ id: z.string() });
const Done = z.object({ ok: z.literal(true) });
const IdParam = z.object({ id: z.uuid() });

/** A WebAuthn assertion as @simplewebauthn/browser returns it. */
const Assertion = z
  .object({
    id: z.string().min(1).max(1024),
    rawId: z.string().min(1).max(1024),
    type: z.literal("public-key"),
    response: z.object({
      clientDataJSON: z.string().max(8192),
      authenticatorData: z.string().max(8192),
      signature: z.string().max(2048),
      userHandle: z.string().max(1024).optional(),
    }),
    clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
    authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  })
  .openapi("PasskeyAssertion", {
    description: "The approver's passkey assertion; its challenge is the manifest's SHA-256",
  });
const ApprovalEvidenceBody = z
  .object({
    reportId: z.uuid().optional(),
    runs: z
      .array(z.object({ test: z.string().min(1).max(200), result: z.enum(["passed", "failed", "skipped"]) }))
      .max(200)
      .optional(),
    link: z.url().max(500).optional(),
  })
  .openapi("ApprovalEvidence", {
    description: "Test evidence: the runs and their results, or a link to them",
  });

/** The actor a principal acts as; tokens have no role here, so they can't decide approvals. */
function actorFrom(p: Principal): Actor {
  const a = actorOf(p);
  return {
    type: a.actorType,
    id: a.actorId,
    name: a.actorName,
    role: p.kind === "user" ? p.role : undefined,
  };
}
const who = (p: Principal) => {
  const a = actorOf(p);
  return { type: a.actorType, id: a.actorId, name: a.actorName };
};

export function mountReleases(
  app: App,
  platform: Platform,
  land: LandscapeSource,
  deps: ReleaseApiDeps,
): void {
  const now = () => platform.now?.() ?? new Date();
  const ctx: ReleaseContext & { prepare: (s: string) => Promise<void> } = {
    db: platform.db,
    workflows: deps.workflows,
    landscape: () => land.index(),
    now,
    prepare: (s) => land.prepare(s),
    policy: deps.policy,
    webauthn: deps.webauthn,
  };
  const cal: CalendarContext = {
    db: platform.db,
    systems: () => land.index().landscape.systems.map((s) => s.sid),
    changed: async (ws) => void (await calendarChanged(ctx, ws)),
    now: () => now().getTime(),
  };
  const integ: IntegrationsContext = {
    db: platform.db,
    server: deps.server ?? { slack: false, email: false },
    seal: (ws, label, plain) => platform.vault.sealFor(ws, label, plain),
    open: (ws, label, sealed) => platform.vault.openFor(ws, label, sealed),
  };
  const humansOnly = (p: Principal & { workspace: WorkspaceContext }) => {
    if (p.kind === "token")
      throw new ServiceError(
        403,
        "approvals, overrides and rollbacks are made by people, not API tokens",
        "forbidden",
      );
    return p;
  };

  // --- Releases --------------------------------------------------------------------------------

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/releases",
      tags: ["releases"],
      summary: "This workspace's releases, newest first",
      responses: { 200: json(z.object({ releases: z.array(Summary) }), "Releases"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      return c.json({ releases: await listReleases(platform.db, p.workspace.id) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases",
      tags: ["releases"],
      summary: "Build a release and, unless it stays a draft, start its workflow",
      request: body(NewRelease),
      responses: { 201: json(Accepted, "The release"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:write");
      const b = c.req.valid("json");
      for (const sys of [
        b.production,
        ...(b.stages ?? []).map((s) => ("system" in s ? s.system : "target" in s ? s.target : undefined)),
      ])
        if (sys) await land.prepare(sys);
      const r = await createRelease(ctx, p.workspace.id, actorFrom(p), {
        name: b.name,
        kind: b.kind,
        production: b.production,
        items: b.items,
        stages: b.stages,
        plannedFor: b.plannedFor,
        submit: b.submit,
        via: p.kind === "token" ? "api" : "ui",
      });
      return c.json(r, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/releases/proposal",
      tags: ["releases"],
      summary: "Release autopilot: the bundle TRiage proposes for the next production window",
      request: { query: z.object({ production: sid.optional() }) },
      responses: {
        200: json(
          z
            .looseObject({
              status: z.literal("ready"),
              items: z.array(z.looseObject({ ref: z.string(), decision: z.string() })),
            })
            .openapi("ReleaseProposal"),
          "The proposal",
        ),
        202: json(
          z
            .object({ status: z.literal("preparing"), retryAfter: z.number().int() })
            .openapi("ReleaseProposalPreparing"),
          "Still simulating: the proposal is ready when asked again in `retryAfter` seconds or so",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      const q = c.req.valid("query");
      // A simulation on real code can take minutes; it continues after this answers.
      const proposal = await proposalWithin(
        platform.db,
        () => land.index(),
        p.workspace.id,
        PROPOSAL_WAIT_MS,
        {
          production: q.production,
          now: now().getTime(),
          prepare: (s) => land.prepare(s),
        },
      );
      if (!proposal) {
        c.header("retry-after", "5");
        return c.json({ status: "preparing" as const, retryAfter: 5 }, 202);
      }
      return c.json({ status: "ready" as const, ...proposal }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/proposal/accept",
      tags: ["releases"],
      summary:
        "Accept the autopilot's proposal, all of it or some: it becomes a release planned for the window",
      request: body(
        z.object({ production: sid.optional(), refs: z.array(z.string().min(1).max(80)).min(1).max(60) }),
      ),
      responses: { 201: json(Accepted, "The release"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:write");
      const b = c.req.valid("json");
      return c.json(
        await acceptProposal(ctx, p.workspace.id, actorFrom(p), { production: b.production, refs: b.refs }),
        201,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/releases/{id}",
      tags: ["releases"],
      summary: "One release: stages, items, approvals, overrides, deploys, rollbacks and messages",
      request: { params: IdParam },
      responses: { 200: json(Detail, "The release"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      const r = await getRelease(platform.db, p.workspace.id, c.req.valid("param").id);
      const needs = await approvalNeeds(
        ctx,
        p.workspace.id,
        r.stages.flatMap((s) => (s.spec ? [s.spec] : [])),
      );
      return c.json({ ...r, needs }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/{id}/approvals/options",
      tags: ["releases"],
      summary: "Start signing an approval with your passkey: the options for the browser's ceremony",
      description:
        "The challenge is the release manifest's SHA-256, so the signature covers exactly what you approve.",
      request: { params: IdParam, ...body(z.object({ stageId })) },
      responses: {
        200: json(
          z.object({ options: z.looseObject({ challenge: z.string() }), manifestHash: z.string() }),
          "WebAuthn request options",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      humansOnly(p);
      return c.json(
        await approvalOptions(
          ctx,
          p.workspace.id,
          actorFrom(p),
          c.req.valid("param").id,
          c.req.valid("json").stageId,
        ),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/{id}/items",
      tags: ["releases"],
      summary: "Add items to a draft release",
      request: { params: IdParam, ...body(z.object({ items: z.array(Item).min(1).max(60) })) },
      responses: { 200: json(Done, "Added"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:write");
      await addItems(ctx, p.workspace.id, actorFrom(p), c.req.valid("param").id, c.req.valid("json").items);
      return c.json({ ok: true as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/{id}/submit",
      tags: ["releases"],
      summary: "Submit a draft: its manifest is fixed and its workflow starts",
      request: { params: IdParam },
      responses: { 200: json(Done, "Submitted"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:write");
      await submitRelease(ctx, p.workspace.id, actorFrom(p), c.req.valid("param").id);
      return c.json({ ok: true as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/{id}/approvals",
      tags: ["releases"],
      summary: "Approve or reject a stage, for the manifest you reviewed (people with the stage's role)",
      request: {
        params: IdParam,
        ...body(
          z
            .object({
              stageId,
              decision: z.enum(["approve", "reject"]),
              manifestHash: z.string().regex(/^[0-9a-f]{64}$/),
              comment: z.string().max(500).optional(),
              evidence: ApprovalEvidenceBody.optional(),
              assertion: Assertion.optional(),
            })
            .openapi("ReleaseDecision"),
        ),
      },
      responses: {
        201: json(
          z.object({
            approvalId: z.string(),
            policy: z
              .object({ decision: z.string(), warn: z.array(z.looseObject({ message: z.string() })) })
              .optional(),
          }),
          "Recorded and signalled",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      humansOnly(p);
      const b = c.req.valid("json");
      return c.json(
        await decide(ctx, p.workspace.id, actorFrom(p), c.req.valid("param").id, { ...b, via: "ui" }),
        201,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/{id}/delegate",
      tags: ["releases"],
      summary: "Hand an approval waiting for you to another member",
      request: { params: IdParam, ...body(z.object({ stageId, to: z.uuid() })) },
      responses: { 200: json(Done, "Delegated"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      humansOnly(p);
      const b = c.req.valid("json");
      await delegateApproval(ctx, p.workspace.id, actorFrom(p), c.req.valid("param").id, {
        ...b,
        organizationId: p.workspace.organizationId,
      });
      return c.json({ ok: true as const }, 200);
    },
  );

  const Justification = z
    .string()
    .min(10)
    .max(1000)
    .openapi({ description: "Why: it goes into the release's evidence" });
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/{id}/override",
      tags: ["releases"],
      summary: "Go past a blocked stage, with a justification",
      request: { params: IdParam, ...body(z.object({ stageId, justification: Justification })) },
      responses: { 201: json(z.object({ overrideId: z.string() }), "Recorded and signalled"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:deploy");
      humansOnly(p);
      return c.json(
        await overrideStage(ctx, p.workspace.id, actorFrom(p), c.req.valid("param").id, c.req.valid("json")),
        201,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/{id}/deploy",
      tags: ["releases"],
      summary: "Deploy now: skip the change window the release is waiting for, with a justification",
      request: { params: IdParam, ...body(z.object({ justification: Justification })) },
      responses: { 201: json(z.object({ overrideId: z.string() }), "Recorded and signalled"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:deploy");
      humansOnly(p);
      const id = c.req.valid("param").id;
      const r = await getRelease(platform.db, p.workspace.id, id);
      const waiting = r.stages.find((s) => s.kind === "window" && s.status === "waiting");
      if (!waiting) throw new ServiceError(409, "the release isn't waiting for a change window", "conflict");
      return c.json(
        await overrideStage(ctx, p.workspace.id, actorFrom(p), id, {
          stageId: waiting.id,
          justification: c.req.valid("json").justification,
        }),
        201,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/{id}/rollback",
      tags: ["releases"],
      summary: "Roll back what the release deployed, newest first",
      request: { params: IdParam, ...body(z.object({ reason: Justification })) },
      responses: { 202: json(z.object({ via: z.enum(["signal", "workflow"]) }), "Rolling back"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:deploy");
      humansOnly(p);
      return c.json(
        await rollbackRelease(
          ctx,
          p.workspace.id,
          actorFrom(p),
          c.req.valid("param").id,
          c.req.valid("json").reason,
        ),
        202,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/{id}/cancel",
      tags: ["releases"],
      summary: "Cancel a release that hasn't deployed anything",
      request: { params: IdParam, ...body(z.object({ reason: z.string().min(3).max(500) })) },
      responses: { 200: json(Done, "Cancelled"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:write");
      await cancelRelease(
        ctx,
        p.workspace.id,
        actorFrom(p),
        c.req.valid("param").id,
        c.req.valid("json").reason,
      );
      return c.json({ ok: true as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/releases/{id}/evidence",
      tags: ["releases"],
      summary:
        "The release's evidence: manifest and hash, approvals, overrides, deploys, rollbacks, messages, the workflow's history digest",
      request: { params: IdParam },
      responses: {
        200: json(Evidence, "Evidence (JSON, v2 with the signatures, policy decisions and audit proofs)"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      const id = c.req.valid("param").id;
      const e = deps.vault
        ? await evidenceDocument(ctx, deps.vault, p.workspace.id, id)
        : await releaseEvidence(ctx, p.workspace.id, id);
      c.header("content-disposition", `attachment; filename="release-${id}-evidence.json"`);
      return c.json(e, 200);
    },
  );

  // --- Evidence packs (P9): the signed bundle for auditors ---------------------------------------

  const vaultOf = () => {
    if (!deps.vault) throw new ServiceError(404, "this server doesn't sign evidence packs", "not_found");
    return deps.vault;
  };

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/releases/{id}/evidence-packs",
      tags: ["releases", "audit"],
      summary: "Build the auditor's bundle: the evidence, its PDF, a verifier, all signed by TRiage",
      description:
        "A zip of evidence.json, evidence.pdf, verify.mjs, VERIFY.md and public-key.pem, with manifest.json listing " +
        "each file's SHA-256 and manifest.sig, TRiage's Ed25519 signature over it. Stored and recorded in the audit log.",
      request: { params: IdParam },
      responses: { 201: json(Pack, "Built and stored"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const pack = await buildEvidencePack(
        { releases: ctx, vault: vaultOf() },
        p.workspace.id,
        actorFrom(p),
        c.req.valid("param").id,
      );
      return c.json(pack, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/releases/{id}/evidence-packs",
      tags: ["releases", "audit"],
      summary: "The release's evidence packs, newest first",
      request: { params: IdParam },
      responses: { 200: json(z.object({ packs: z.array(Pack) }), "Packs"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      return c.json(
        { packs: await listEvidencePacks(platform.db, p.workspace.id, c.req.valid("param").id) },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/evidence-packs/{id}",
      tags: ["audit"],
      summary:
        "An evidence pack, checked again: TRiage's signature with a key it trusts, and every file's hash",
      request: { params: IdParam },
      responses: {
        200: json(z.object({ pack: Pack, check: PackCheck }), "The pack and its check"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const id = c.req.valid("param").id;
      const [pack, check] = await Promise.all([
        getEvidencePack(platform.db, p.workspace.id, id),
        checkEvidencePack(platform.db, vaultOf(), p.workspace.id, id),
      ]);
      return c.json({ pack, check }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/evidence-packs/{id}/bundle",
      tags: ["audit"],
      summary: "Download an evidence pack's zip",
      request: { params: IdParam },
      responses: { 200: binary("application/zip", "The bundle"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const b = await evidenceBundle(platform.db, p.workspace.id, c.req.valid("param").id);
      return c.body(new Uint8Array(b.data), 200, {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${b.name}"`,
        "cache-control": "private, no-store",
      });
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/evidence-packs/{id}/files/{name}",
      tags: ["audit"],
      summary:
        "One file of an evidence pack: the PDF, the JSON, the verifier, the key or the signed manifest",
      request: { params: z.object({ id: z.uuid(), name: z.enum(PACK_FILES) }) },
      responses: { 200: binary("application/octet-stream", "The file"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const { id, name } = c.req.valid("param");
      const f = await evidenceFile(platform.db, p.workspace.id, id, name);
      return c.body(new Uint8Array(f.data), 200, {
        "content-type": f.type,
        "content-disposition": `${name === "evidence.pdf" ? "inline" : "attachment"}; filename="release-${f.releaseId.slice(0, 8)}-${name}"`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      });
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/approvals",
      tags: ["releases"],
      summary: "Approvals waiting for you: your role's, and those delegated to you",
      responses: {
        200: json(
          z.object({ approvals: z.array(z.looseObject({ releaseId: z.string(), stageId: z.string() })) }),
          "Your inbox",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      return c.json({ approvals: await openApprovals(platform.db, p.workspace.id, actorFrom(p)) }, 200);
    },
  );

  // --- Calendar --------------------------------------------------------------------------------

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/calendar",
      tags: ["calendar"],
      summary: "Change windows and coming freezes",
      responses: {
        200: json(z.looseObject({ defaults: z.boolean() }).openapi("Calendar"), "The calendar"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      return c.json(await listCalendar(platform.db, p.workspace.id, now().getTime()), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/calendar/windows",
      tags: ["calendar"],
      summary: "Book a recurring change window; releases waiting for one look again",
      request: body(
        z
          .object({
            name: z.string().max(80).optional(),
            systems: z.array(sid).max(20).default([]).openapi({ description: "Empty: every system" }),
            days: z
              .array(z.number().int().min(0).max(6))
              .min(1)
              .max(7)
              .openapi({ description: "0 = Sunday … 6 = Saturday" }),
            start: z.string().openapi({ example: "02:00" }),
            durationMinutes: z.number().int(),
            timeZone: z.string().openapi({ example: "Europe/Berlin" }),
          })
          .openapi("NewChangeWindow"),
      ),
      responses: { 201: json(Accepted, "Booked"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:write");
      return c.json(await addWindow(cal, p.workspace.id, who(p), c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/calendar/freezes",
      tags: ["calendar"],
      summary: "Book a change freeze; releases waiting for a window look again",
      request: body(
        z
          .object({
            systems: z.array(sid).max(20).default([]),
            startsAt: z.iso.datetime(),
            endsAt: z.iso.datetime(),
            reason: z.string().min(3).max(200),
          })
          .openapi("NewFreeze"),
      ),
      responses: { 201: json(Accepted, "Booked"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:write");
      return c.json(await addFreeze(cal, p.workspace.id, who(p), c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/calendar/{kind}/{id}",
      tags: ["calendar"],
      summary: "Remove a change window or a freeze",
      request: { params: z.object({ kind: z.enum(["windows", "freezes"]), id: z.uuid() }) },
      responses: { 200: json(Done, "Removed"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:write");
      const { kind, id } = c.req.valid("param");
      await removeCalendarEntry(cal, p.workspace.id, who(p), kind === "windows" ? "window" : "freeze", id);
      return c.json({ ok: true as const }, 200);
    },
  );

  // --- Integrations ----------------------------------------------------------------------------

  const Integrations = z
    .looseObject({ server: z.object({ slack: z.boolean(), email: z.boolean() }) })
    .openapi("Integrations");
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/integrations",
      tags: ["integrations"],
      summary: "Where approval requests go: Slack, Teams, email",
      responses: {
        200: json(Integrations, "The workspace's channels (never the Teams webhook URL)"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "workspaces:manage");
      return c.json(await listIntegrations(integ, p.workspace.id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/v1/integrations/{kind}",
      tags: ["integrations"],
      summary: "Set up Slack (workspace and channel), Teams (incoming webhook) or email (addresses)",
      request: {
        params: z.object({ kind: z.enum(["slack", "teams", "email"]) }),
        ...body(
          z
            .object({
              enabled: z.boolean().optional(),
              teamId: z.string().max(30).optional(),
              channel: z.string().max(30).optional(),
              webhookUrl: z.url().max(2000).optional(),
              to: z.array(z.string().max(200)).max(20).optional(),
            })
            .openapi("IntegrationSettings"),
        ),
      },
      responses: { 200: json(Done, "Saved"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "workspaces:manage");
      const { kind } = c.req.valid("param");
      const b = c.req.valid("json");
      if (kind !== "email") {
        if (p.workspace.demo)
          throw new ServiceError(403, "Demo workspaces can't connect Slack or Teams", "demo");
        if (!hasFeature(p.workspace.plan, kind))
          throw new ServiceError(
            403,
            `Approvals in ${kind === "slack" ? "Slack" : "Teams"} come with the Team plan`,
            "plan_required",
          );
      }
      if (kind === "slack")
        await setSlack(integ, p.workspace.id, who(p), {
          teamId: b.teamId ?? "",
          channel: b.channel ?? "",
          enabled: b.enabled,
        });
      else if (kind === "teams")
        await setTeams(integ, p.workspace.id, who(p), { webhookUrl: b.webhookUrl, enabled: b.enabled });
      else await setEmail(integ, p.workspace.id, who(p), { to: b.to ?? [], enabled: b.enabled });
      return c.json({ ok: true as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/integrations/{kind}",
      tags: ["integrations"],
      summary: "Remove an approval channel",
      request: { params: z.object({ kind: z.enum(["slack", "teams", "email"]) }) },
      responses: { 200: json(Done, "Removed"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "workspaces:manage");
      await removeIntegration(integ, p.workspace.id, who(p), c.req.valid("param").kind);
      return c.json({ ok: true as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/v1/integrations/slack/people/{slackUserId}",
      tags: ["integrations"],
      summary: "Say which member a Slack user is, so their button presses act as them",
      request: {
        params: z.object({ slackUserId: z.string().max(30) }),
        ...body(z.object({ userId: z.uuid() })),
      },
      responses: { 200: json(Done, "Linked"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "workspaces:manage");
      await linkSlackUser(integ, p.workspace.id, p.workspace.organizationId, who(p), {
        slackUserId: c.req.valid("param").slackUserId,
        userId: c.req.valid("json").userId,
      });
      return c.json({ ok: true as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/integrations/slack/people/{slackUserId}",
      tags: ["integrations"],
      summary: "Unlink a Slack user",
      request: { params: z.object({ slackUserId: z.string().max(30) }) },
      responses: { 200: json(Done, "Unlinked"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "workspaces:manage");
      await unlinkSlackUser(integ, p.workspace.id, who(p), c.req.valid("param").slackUserId);
      return c.json({ ok: true as const }, 200);
    },
  );

  /**
   * Slack's interactivity request URL (plan P8, done-when 2). No session or token: Slack signs the
   * request with the app's signing secret, and the button's value names the release and stage. The
   * person is the Slack user an admin linked; they decide with their own role.
   */
  app.post("/v1/integrations/slack/interactions", async (c) => {
    const secret = deps.slackSigningSecret;
    if (!secret)
      return c.json(
        { error: "Slack isn't set up on this server (SLACK_SIGNING_SECRET)", code: "not_configured" },
        404,
      );
    const raw = await c.req.text();
    if (raw.length > 100_000) return c.json({ error: "too large" }, 413);
    if (
      !verifySlack(
        secret,
        c.req.header("x-slack-request-timestamp"),
        c.req.header("x-slack-signature"),
        raw,
        Date.now(),
      )
    )
      return c.json({ error: "bad Slack signature", code: "bad_signature" }, 401);
    const action = slackAction(raw);
    // Other interactions (the "Open in TRiage" link button) need no answer.
    if (!action) return c.body(null, 200);
    const reply = await slackDecision(ctx, action);
    return c.json({ response_type: "ephemeral", replace_original: false, text: reply.text }, 200);
  });

  // --- Signed approval links (the phone screen) ------------------------------------------------

  const linkView = async (p: Principal & { workspace: WorkspaceContext }, token: string) => {
    const v = await readApprovalLink(platform.db, deps.linkKey, token, p.workspace.id, now().getTime());
    const a = actorFrom(p);
    const spec = v.stage.spec as { role?: string } | null;
    const req = v.stage.request;
    const canDecide =
      p.kind === "user" &&
      v.stage.status === "waiting" &&
      v.release.manifestHash === v.claims.h &&
      (a.role === spec?.role || a.role === "admin" || req?.delegatedTo === a.id);
    return { ...v, canDecide, current: v.release.manifestHash === v.claims.h };
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/approval-links/{token}",
      tags: ["releases"],
      summary: "What a signed approval link points at, for the signed-in member it was sent to",
      request: { params: z.object({ token: z.string().min(10).max(2000) }) },
      responses: {
        200: json(
          z.looseObject({ canDecide: z.boolean(), current: z.boolean() }).openapi("ApprovalLink"),
          "The release and stage",
        ),
        410: problem("Expired"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      const v = await linkView(p, c.req.valid("param").token);
      const spec = v.stage.spec as StageSpec | null;
      const needs = spec ? (await approvalNeeds(ctx, p.workspace.id, [spec]))[spec.id] : undefined;
      return c.json(
        {
          claims: { stageId: v.claims.s, expiresAt: new Date(v.claims.e * 1000).toISOString() },
          release: v.release,
          stage: v.stage,
          canDecide: v.canDecide,
          current: v.current,
          needs: needs ?? null,
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/approval-links/{token}",
      tags: ["releases"],
      summary: "Approve or reject through a signed link (the phone screen)",
      request: {
        params: z.object({ token: z.string().min(10).max(2000) }),
        ...body(
          z.object({
            decision: z.enum(["approve", "reject"]),
            comment: z.string().max(500).optional(),
            evidence: ApprovalEvidenceBody.optional(),
            assertion: Assertion.optional(),
          }),
        ),
      },
      responses: {
        201: json(z.object({ approvalId: z.string() }), "Recorded and signalled"),
        410: problem("Expired"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      humansOnly(p);
      const v = await linkView(p, c.req.valid("param").token);
      const b = c.req.valid("json");
      return c.json(
        await decide(ctx, p.workspace.id, actorFrom(p), v.claims.r, {
          stageId: v.claims.s,
          decision: b.decision,
          manifestHash: v.claims.h,
          comment: b.comment,
          evidence: b.evidence,
          assertion: b.assertion,
          via: "phone",
        }),
        201,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/approval-links/{token}/options",
      tags: ["releases"],
      summary: "Start signing through a signed link: the options for the phone's passkey ceremony",
      request: { params: z.object({ token: z.string().min(10).max(2000) }) },
      responses: {
        200: json(
          z.object({ options: z.looseObject({ challenge: z.string() }), manifestHash: z.string() }),
          "WebAuthn request options",
        ),
        410: problem("Expired"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "releases:read");
      humansOnly(p);
      const v = await linkView(p, c.req.valid("param").token);
      if (!v.current)
        throw new ServiceError(
          409,
          "the release changed since this link was sent: open it in TRiage",
          "conflict",
        );
      return c.json(await approvalOptions(ctx, p.workspace.id, actorFrom(p), v.claims.r, v.claims.s), 200);
    },
  );
}
