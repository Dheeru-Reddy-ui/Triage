import { createRoute, z } from "@hono/zod-openapi";
import type { AiRouter } from "@triage/ai";
import { appendAudit, schema, withWorkspace } from "@triage/db";
import {
  type AuditVault,
  actorOf,
  anchorWorkspace,
  askCopilot,
  checkAnchors,
  copilotExamples,
  eventProof,
  getReview,
  listAudit,
  matchTemplate,
  publicKeyPem,
  requirePermission,
  reserveSharedAi,
  ServiceError,
  verifyVault,
} from "@triage/services";
import { eq } from "drizzle-orm";
import { type App, type Platform, principalOf } from "./platform";

/**
 * The audit log (plan P9, API G.3, screen 7): the log itself, its verification (the hash chain from
 * the first event, then every signed anchor and its Rekor entry), each event's inclusion proof in its
 * anchor's Merkle tree, the anchors, and the public keys an auditor checks signatures with. And the
 * audit copilot (ADR-026): a question in, rows and an answer that cites them out.
 */

export interface AuditApiDeps {
  vault: AuditVault;
  /** The shared model, for the copilot's questions no template answers (within the AI quota). */
  router?: AiRouter | undefined;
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
} as const;
const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const Event = z
  .object({
    seq: z.number().int(),
    at: z.string(),
    actorType: z.string(),
    actorName: z.string().nullable(),
    action: z.string(),
    subjectType: z.string().nullable(),
    subjectId: z.string().nullable(),
    data: z.record(z.string(), z.unknown()),
    hash: z.string(),
    prevHash: z.string(),
  })
  .openapi("AuditEvent");

const Anchor = z
  .looseObject({
    id: z.string(),
    day: z.string(),
    from: z.number().int(),
    to: z.number().int(),
    count: z.number().int(),
    root: z.string(),
    ok: z.boolean(),
    problems: z.array(z.string()),
  })
  .openapi("AuditAnchor");

const Verification = z
  .looseObject({
    ok: z.boolean(),
    chain: z.looseObject({
      ok: z.boolean(),
      events: z.number().int(),
      brokenAt: z.number().int().optional(),
    }),
    anchors: z.array(Anchor),
    unanchored: z.object({ from: z.number(), to: z.number(), count: z.number() }).nullable(),
    key: z.object({ id: z.string(), publicKeyPem: z.string() }),
    checkedAt: z.string(),
  })
  .openapi("AuditVerification");

const Proof = z
  .looseObject({ seq: z.number().int(), hash: z.string(), anchored: z.boolean() })
  .openapi("AuditEventProof");

const Keys = z
  .object({
    current: z.string(),
    keys: z.array(z.object({ id: z.string(), algorithm: z.literal("Ed25519"), publicKeyPem: z.string() })),
    rekor: z.object({ enabled: z.boolean(), url: z.string().nullable(), checkpointsChecked: z.boolean() }),
  })
  .openapi("AuditKeys");

const Row = z.record(z.string(), z.unknown());
const Examples = z
  .object({
    examples: z.array(z.object({ id: z.string(), question: z.string() })),
    model: z.enum(["own", "shared", "none"]),
  })
  .openapi("CopilotExamples");
const CopilotResult = z
  .discriminatedUnion("status", [
    z.object({
      status: z.literal("answered"),
      question: z.string(),
      via: z.enum(["template", "model"]),
      template: z.string().optional(),
      sql: z.string(),
      explanation: z.string().optional(),
      views: z.array(z.string()),
      columns: z.array(z.string()),
      rows: z.array(Row),
      truncated: z.boolean(),
      answer: z.object({
        text: z.string(),
        citations: z.array(z.number().int()),
        by: z.enum(["template", "model", "rows"]),
      }),
      refs: z.array(
        z.object({ n: z.number().int(), release: z.string().optional(), seq: z.number().int().optional() }),
      ),
      model: z
        .object({ provider: z.string(), model: z.string(), promptVersion: z.number().int() })
        .optional(),
      ms: z.number().int(),
    }),
    z.object({
      status: z.literal("refused"),
      question: z.string(),
      reason: z.string(),
      sql: z.string().optional(),
      examples: z.array(z.string()),
    }),
  ])
  .openapi("CopilotResult");

export function mountAudit(app: App, platform: Platform, deps: AuditApiDeps): void {
  const { vault } = deps;
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/reviews/{id}/evidence",
      tags: ["reviews"],
      summary: "Export a signed review evidence pack",
      request: { params: z.object({ id: z.uuid() }) },
      responses: {
        200: json(
          z.object({
            algorithm: z.literal("Ed25519"),
            keyId: z.string(),
            payload: z.string(),
            signature: z.string(),
          }),
          "Base64 JSON and detached signature over the decoded bytes",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "reviews:read");
      const ws = p.workspace.id;
      const r = await getReview(platform.db, ws, c.req.valid("param").id);
      if (!r) throw new ServiceError(404, "Review not found");
      const bytes = Buffer.from(JSON.stringify({ format: "triage.review.v1", workspaceId: ws, review: r }));
      const signature = Buffer.from(await vault.key.sign(bytes)).toString("base64");
      await withWorkspace(platform.db, ws, (tx) =>
        appendAudit(tx, ws, {
          ...actorOf(p),
          action: "review.evidence_exported",
          subjectType: "review",
          subjectId: r.id,
          data: { keyId: vault.key.id },
        }),
      );
      c.header("Content-Disposition", 'attachment; filename="review-' + r.id + '.json"');
      c.header("Cache-Control", "private, no-store");
      return c.json(
        { algorithm: "Ed25519" as const, keyId: vault.key.id, payload: bytes.toString("base64"), signature },
        200,
      );
    },
  );
  const now = () => deps.now?.() ?? new Date();

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/audit",
      tags: ["audit"],
      summary: "The audit log, newest first; filter by action, actor or subject",
      request: {
        query: z.object({
          before: z.coerce.number().int().positive().optional(),
          limit: z.coerce.number().int().min(1).max(200).optional(),
          action: z.string().max(80).optional(),
          actor: z.string().max(80).optional(),
          subjectType: z.string().max(40).optional(),
          subjectId: z.string().max(80).optional(),
        }),
      },
      responses: {
        200: json(
          z.object({ events: z.array(Event), next: z.number().int().nullable() }),
          "A page of events",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const q = c.req.valid("query");
      return c.json(
        await withWorkspace(platform.db, p.workspace.id, (tx) => listAudit(tx, p.workspace.id, q)),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/audit/verify",
      tags: ["audit"],
      summary:
        "Recompute the hash chain from the first event, then check every anchor: its events, its signature, its link and its Rekor entry",
      responses: { 200: json(Verification, "What holds and where it breaks"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const v = await withWorkspace(platform.db, p.workspace.id, (tx) =>
        verifyVault(tx, p.workspace.id, vault),
      );
      return c.json({ ...v, checkedAt: now().toISOString() }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/audit/anchors",
      tags: ["audit"],
      summary: "The signed daily anchors, each checked",
      responses: { 200: json(z.object({ anchors: z.array(Anchor) }), "Anchors, oldest first"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const anchors = await withWorkspace(platform.db, p.workspace.id, (tx) =>
        checkAnchors(tx, p.workspace.id, vault),
      );
      return c.json({ anchors }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/audit/anchors",
      tags: ["audit"],
      summary: "Anchor the events since the last anchor now, unless today has one (admins)",
      responses: {
        200: json(z.object({ anchor: Anchor.nullable(), reason: z.string().optional() }), "The new anchor"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "workspaces:manage");
      const ws = p.workspace.id;
      const row = await anchorWorkspace(platform.db, ws, vault, now());
      if (!row)
        return c.json({ anchor: null, reason: "today has an anchor already, or nothing is new" }, 200);
      const anchors = await withWorkspace(platform.db, ws, (tx) => checkAnchors(tx, ws, vault));
      const a = actorOf(p);
      await withWorkspace(platform.db, ws, (tx) =>
        appendAudit(tx, ws, {
          actorType: a.actorType,
          actorId: a.actorId,
          actorName: a.actorName,
          action: "audit.anchor_requested",
          subjectType: "audit_anchor",
          subjectId: row.id,
          data: { day: row.day },
        }),
      );
      return c.json({ anchor: anchors.find((x) => x.id === row.id) ?? null }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/audit/anchors/{id}/statement",
      tags: ["audit"],
      summary: "An anchor's signed statement, signature and key: what rekor-cli and openssl check",
      request: { params: z.object({ id: z.uuid() }) },
      responses: {
        200: json(
          z.object({
            statement: z.string(),
            signature: z.string(),
            keyId: z.string(),
            publicKeyPem: z.string(),
            rekor: z.object({ url: z.string().nullable(), uuid: z.string().nullable() }),
          }),
          "The statement as signed",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const id = c.req.valid("param").id;
      const [a] = await withWorkspace(platform.db, p.workspace.id, (tx) =>
        tx.select().from(schema.auditAnchors).where(eq(schema.auditAnchors.id, id)),
      );
      if (!a) throw new ServiceError(404, "no such anchor", "not_found");
      const key = vault.trusted.get(a.keyId);
      return c.json(
        {
          statement: a.statement,
          signature: a.signature,
          keyId: a.keyId,
          publicKeyPem: key ? publicKeyPem(key) : "",
          rekor: { url: a.rekorUrl, uuid: a.rekorUuid },
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/audit/events/{seq}/proof",
      tags: ["audit"],
      summary: "An event's inclusion proof in its anchor's Merkle tree",
      request: { params: z.object({ seq: z.coerce.number().int().positive() }) },
      responses: { 200: json(Proof, "The audit path and whether it holds"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const seq = c.req.valid("param").seq;
      const proof = await withWorkspace(platform.db, p.workspace.id, (tx) =>
        eventProof(tx, p.workspace.id, seq),
      );
      if (!proof) throw new ServiceError(404, `no audit event ${seq}`, "not_found");
      return c.json(proof, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/audit/keys",
      tags: ["audit"],
      summary: "The public keys TRiage signs anchors and evidence packs with",
      responses: { 200: json(Keys, "Ed25519 public keys as PEM"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      return c.json(
        {
          current: vault.key.id,
          keys: [...vault.trusted].map(([id, key]) => ({
            id,
            algorithm: "Ed25519" as const,
            publicKeyPem: publicKeyPem(key),
          })),
          rekor: {
            enabled: Boolean(vault.rekor),
            url: vault.rekor?.url ?? null,
            checkpointsChecked: Boolean(vault.rekorKey),
          },
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/audit/copilot",
      tags: ["audit"],
      summary: "The questions the audit copilot answers without a model, and which model answers the rest",
      responses: { 200: json(Examples, "Example questions"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const own = await platform.routers.get(p.workspace.id);
      const model = own ? ("own" as const) : deps.router ? ("shared" as const) : ("none" as const);
      return c.json({ examples: copilotExamples(), model }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/audit/copilot",
      tags: ["audit"],
      summary:
        "Ask the audit copilot: one read-only query over the workspace's records, and an answer citing its rows",
      description:
        "Known questions are answered by templates; the rest by the workspace's model, within its AI quota. The SQL runs as a read-only role that sees only this workspace's rows in the copilot views, and each question is recorded in the audit log.",
      request: {
        body: {
          content: { "application/json": { schema: z.object({ question: z.string().min(3).max(500) }) } },
        },
      },
      responses: {
        200: json(CopilotResult, "The answer, or why there is none"),
        ...errors,
        429: problem("Too many questions"),
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "audit:read");
      const { question } = c.req.valid("json");
      const ws = p.workspace;
      const a = actorOf(p);
      const actor = { type: a.actorType, id: a.actorId, name: a.actorName };
      // A model only when the question needs one: the workspace's own key, else the shared key
      // within the workspace's AI quota (handed back if the model was never asked).
      let router: AiRouter | undefined;
      let release: (() => Promise<void>) | undefined;
      let noModel: string | undefined;
      if (!matchTemplate(question)) {
        const own = await platform.routers.get(ws.id);
        if (own) router = own.router;
        else if (deps.router) {
          const r = await reserveSharedAi(platform.db, ws, now());
          if (r.ok) {
            router = deps.router;
            release = r.release;
          } else
            noModel = `this workspace's ${r.allowance.limit} AI runs for today are used; they come back at 00:00 UTC. The example questions don't need one`;
        }
      }
      try {
        const result = await askCopilot(
          { db: platform.db, router, now, noModel },
          { id: ws.id, dataMode: ws.dataMode },
          actor,
          question,
        );
        if (result.status !== "answered" || result.via !== "model") await release?.();
        return c.json(result, 200);
      } catch (e) {
        await release?.();
        throw e;
      }
    },
  );
}
