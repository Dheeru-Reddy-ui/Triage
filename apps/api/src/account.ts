import { createRoute, z } from "@hono/zod-openapi";
import { DATA_MODES } from "@triage/ai";
import { appendAudit, withWorkspace } from "@triage/db";
import {
  addProviderKey,
  BYOK_PROVIDERS,
  createToken,
  DEMO,
  event,
  listTokens,
  membershipsOf,
  PERSONAS,
  type Principal,
  removeProviderKey,
  requirePermission,
  revokeToken,
  ServiceError,
  setDataMode,
  sharedAiAllowance,
  startDemo,
  TOKEN_SCOPES,
  type WorkspaceEventType,
} from "@triage/services";
import { type App, type Platform, principalOf } from "./platform";

/**
 * Accounts and settings (plan P6): who am I, workspaces, API tokens, model keys, usage and the
 * visitor demo. Members, invitations, teams, passkeys and TOTP are Better Auth's own routes under
 * /api/auth.
 */

const Problem = z.object({ error: z.string(), code: z.string().optional() }).openapi("Problem");
const errors = {
  401: { description: "No or bad credentials", content: { "application/json": { schema: Problem } } },
  403: { description: "Not allowed", content: { "application/json": { schema: Problem } } },
  429: { description: "Rate limited", content: { "application/json": { schema: Problem } } },
} as const;
const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const Workspace = z
  .object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    organizationId: z.string(),
    organizationName: z.string(),
    plan: z.enum(["free", "team", "enterprise"]),
    demo: z.boolean(),
    dataMode: z.enum(["public", "trusted", "local"]),
    expiresAt: z.string().nullable(),
  })
  .openapi("Workspace");

const Persona = z
  .object({ id: z.string(), name: z.string(), role: z.string(), title: z.string(), does: z.string() })
  .openapi("Persona");

const Me = z
  .object({
    kind: z.enum(["user", "token"]),
    user: z
      .object({ id: z.string(), name: z.string(), email: z.string(), anonymous: z.boolean() })
      .optional(),
    token: z.object({ id: z.string(), name: z.string(), scopes: z.array(z.string()) }).optional(),
    workspace: Workspace.optional(),
    role: z.string().optional(),
    persona: Persona.optional(),
    permissions: z.array(z.string()),
    workspaces: z.array(Workspace.extend({ role: z.string() })).optional(),
  })
  .openapi("Me");

const Token = z
  .object({
    id: z.string(),
    name: z.string(),
    prefix: z.string(),
    scopes: z.array(z.string()),
    ratePerMinute: z.number(),
    createdAt: z.string(),
    expiresAt: z.string().nullable(),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
  })
  .openapi("ApiToken");

const NewToken = z
  .object({
    name: z.string().min(1).max(80).openapi({ example: "GitHub Action" }),
    scopes: z
      .array(z.enum(TOKEN_SCOPES))
      .min(1)
      .openapi({ example: ["reviews:write", "reviews:read"] }),
    expiresInDays: z
      .number()
      .int()
      .min(1)
      .max(366)
      .nullable()
      .optional()
      .openapi({ description: "null: never" }),
    ratePerMinute: z.number().int().min(1).max(600).optional(),
  })
  .openapi("NewToken");

const ProviderKey = z
  .object({ provider: z.string(), last4: z.string(), addedAt: z.string() })
  .openapi("ProviderKey");

const Allowance = z
  .object({ limit: z.number(), used: z.number(), remaining: z.number(), resetsAt: z.string() })
  .openapi("Allowance");

const workspaceOf = (p: Principal) =>
  p.workspace && {
    id: p.workspace.id,
    name: p.workspace.name,
    slug: p.workspace.slug,
    organizationId: p.workspace.organizationId,
    organizationName: p.workspace.organizationName,
    plan: p.workspace.plan,
    demo: p.workspace.demo,
    dataMode: p.workspace.dataMode,
    expiresAt: p.workspace.expiresAt,
  };

function signedIn(p: Principal | undefined): asserts p is Principal {
  if (!p) throw new ServiceError(401, "sign in, or send an API token", "unauthenticated");
}

function person(p: Principal): asserts p is Principal & { kind: "user" } {
  if (p.kind !== "user") throw new ServiceError(403, "API tokens can't manage tokens or keys", "forbidden");
}

export function mountAccount(app: App, platform: Platform): void {
  const now = () => platform.now?.() ?? new Date();
  // Open screens of the workspace refresh; a failed publish never fails the change itself.
  const notify = (type: WorkspaceEventType, workspaceId: string) =>
    platform.bus?.publish(event(type, workspaceId, undefined, now())).catch(() => {});

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/me",
      tags: ["account"],
      summary: "Who is calling, in which workspace, with which permissions",
      responses: { 200: json(Me, "The caller"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      signedIn(p);
      const base = { permissions: [...p.permissions].sort(), workspace: workspaceOf(p) };
      if (p.kind === "token")
        return c.json(
          {
            ...base,
            kind: "token" as const,
            token: { id: p.token.id, name: p.token.name, scopes: p.token.scopes },
          },
          200,
        );
      const all = await membershipsOf(platform.db, p.user.id);
      return c.json(
        {
          ...base,
          kind: "user" as const,
          user: p.user,
          role: p.role,
          persona: p.persona,
          workspaces: all.map((m) => ({
            id: m.workspaceId,
            name: m.workspaceName,
            slug: m.workspaceSlug,
            organizationId: m.organizationId,
            organizationName: m.organizationName,
            plan: m.plan,
            demo: m.demo,
            dataMode: m.dataMode,
            expiresAt: m.expiresAt,
            role: m.role,
          })),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/v1/workspace",
      tags: ["account"],
      summary: "Change the current workspace's data mode (D.7)",
      request: {
        body: {
          content: {
            "application/json": {
              schema: z.object({ dataMode: z.enum(DATA_MODES as ["public", "trusted", "local"]) }),
            },
          },
          required: true,
        },
      },
      responses: { 200: json(Workspace, "The workspace"), ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "workspaces:manage");
      const { dataMode } = c.req.valid("json");
      if (p.workspace.demo && dataMode !== "public")
        throw new ServiceError(400, "the demo runs on open-source code in public mode", "demo");
      await setDataMode(platform.db, p.workspace.id, dataMode);
      await withWorkspace(platform.db, p.workspace.id, (tx) =>
        appendAudit(tx, p.workspace.id, {
          actorType: p.kind === "token" ? "token" : "user",
          actorId: p.kind === "token" ? p.token.id : p.user.id,
          action: "workspace.data_mode",
          subjectType: "workspace",
          subjectId: p.workspace.id,
          data: { from: p.workspace.dataMode, to: dataMode },
        }),
      );
      await notify("workspace.changed", p.workspace.id);
      return c.json({ ...workspaceOf(p)!, dataMode }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/tokens",
      tags: ["tokens"],
      summary: "API tokens: everyone's for admins, your own otherwise",
      responses: {
        200: json(z.object({ tokens: z.array(Token), scopes: z.array(z.string()) }), "Tokens"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "tokens:manage");
      person(p);
      const tokens = await listTokens(
        platform.db,
        p.workspace.id,
        p.role === "admin" ? undefined : p.user.id,
      );
      return c.json({ tokens, scopes: TOKEN_SCOPES.filter((s) => p.permissions.has(s)) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/tokens",
      tags: ["tokens"],
      summary: "Create an API token (shown once)",
      request: { body: { content: { "application/json": { schema: NewToken } }, required: true } },
      responses: {
        201: json(z.object({ token: z.string(), record: Token }), "The token, shown once"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "tokens:manage");
      person(p);
      const body = c.req.valid("json");
      const created = await createToken(platform.db, {
        workspaceId: p.workspace.id,
        name: body.name,
        scopes: body.scopes,
        userId: p.user.id,
        role: p.role ?? "",
        expiresInDays: body.expiresInDays,
        ratePerMinute: body.ratePerMinute,
        now: now(),
      });
      await notify("tokens.changed", p.workspace.id);
      c.header("Cache-Control", "no-store");
      return c.json(created, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/tokens/{id}",
      tags: ["tokens"],
      summary: "Revoke an API token",
      request: { params: z.object({ id: z.uuid() }) },
      responses: { 204: { description: "Revoked" }, ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "tokens:manage");
      person(p);
      await revokeToken(platform.db, p.workspace.id, c.req.valid("param").id, p.user.id, {
        now: now(),
        onlyOwn: p.role !== "admin",
      });
      await notify("tokens.changed", p.workspace.id);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/provider-keys",
      tags: ["keys"],
      summary: "The workspace's own model keys (provider and last four characters only)",
      responses: {
        200: json(z.object({ keys: z.array(ProviderKey), providers: z.array(z.string()) }), "Keys"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "keys:manage");
      return c.json({ keys: await platform.vault.list(p.workspace.id), providers: [...BYOK_PROVIDERS] }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/v1/provider-keys/{provider}",
      tags: ["keys"],
      summary: "Add or replace a model key, checked with a 1-token call",
      request: {
        params: z.object({ provider: z.enum(BYOK_PROVIDERS) }),
        body: {
          content: { "application/json": { schema: z.object({ apiKey: z.string().min(8).max(400) }) } },
          required: true,
        },
      },
      responses: {
        200: json(ProviderKey.pick({ provider: true, last4: true }), "Stored"),
        400: json(Problem, "Rejected"),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "keys:manage");
      person(p);
      if (p.workspace.demo) throw new ServiceError(400, "demo workspaces run on the shared key", "demo");
      const added = await addProviderKey(
        {
          db: platform.db,
          vault: platform.vault,
          registry: platform.registry,
          fetch: platform.fetch,
          env: platform.env,
        },
        {
          workspaceId: p.workspace.id,
          provider: c.req.valid("param").provider,
          apiKey: c.req.valid("json").apiKey,
          userId: p.user.id,
        },
      );
      platform.routers.invalidate(p.workspace.id);
      await notify("keys.changed", p.workspace.id);
      c.header("Cache-Control", "no-store");
      return c.json(added, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/provider-keys/{provider}",
      tags: ["keys"],
      summary: "Remove a model key",
      request: { params: z.object({ provider: z.enum(BYOK_PROVIDERS) }) },
      responses: { 204: { description: "Removed" }, ...errors },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "keys:manage");
      person(p);
      await removeProviderKey(
        { db: platform.db, vault: platform.vault, registry: platform.registry },
        { workspaceId: p.workspace.id, provider: c.req.valid("param").provider, userId: p.user.id },
      );
      platform.routers.invalidate(p.workspace.id);
      await notify("keys.changed", p.workspace.id);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/usage",
      tags: ["usage"],
      summary: "Today's AI reviews on the shared key, and the workspace's own keys",
      responses: {
        200: json(
          z.object({
            sharedAi: Allowance,
            ownKeys: z.array(z.object({ provider: z.string(), last4: z.string() })),
            providerQuota: z.array(z.record(z.string(), z.unknown())),
          }),
          "Usage",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "reviews:read");
      const own = await platform.routers.get(p.workspace.id);
      const keys = own ? await platform.vault.list(p.workspace.id) : [];
      return c.json(
        {
          sharedAi: await sharedAiAllowance(platform.db, p.workspace, now()),
          ownKeys: keys.map((k) => ({ provider: k.provider, last4: k.last4 })),
          // Each own key's remaining quota as the provider's rate-limit headers last reported it.
          providerQuota: own
            ? own.router.quota
                .snapshot()
                .filter((q) => own.providers.includes(q.provider))
                .map((q) => ({ ...q }))
            : [],
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/demo/personas",
      tags: ["demo"],
      summary: "The demo's personas (B.1)",
      responses: {
        200: json(z.object({ personas: z.array(Persona), liveRunsPerDay: z.number() }), "Personas"),
      },
    }),
    (c) => c.json({ personas: [...PERSONAS], liveRunsPerDay: DEMO.aiReviewsPerDay }, 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/demo",
      tags: ["demo"],
      summary: "Start (or return) this visitor's demo workspace",
      description:
        "Needs a visitor session from POST /api/auth/sign-in/anonymous. The workspace lives 24 hours.",
      responses: {
        200: json(
          z.object({
            workspaceId: z.string(),
            organizationId: z.string(),
            expiresAt: z.string().nullable(),
            created: z.boolean(),
          }),
          "The demo workspace",
        ),
        409: json(Problem, "Signed in as a real user"),
        ...errors,
      },
    }),
    async (c) => c.json(await startDemo(platform, c.req.raw.headers), 200),
  );
}
