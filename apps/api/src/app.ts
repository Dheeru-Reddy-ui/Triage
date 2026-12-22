import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { CLIENT_ADDRESS_HEADER, MemoryBus, ServiceError } from "@triage/services";
import { HTTPException } from "hono/http-exception";
import { mountAccount } from "./account";
import { mountAnalytics } from "./analytics";
import { type AuditApiDeps, mountAudit } from "./audit";
import { mountBridge } from "./bridge";
import { type CleanCoreApiDeps, mountCleanCore } from "./cleancore";
import { mountDeveloper } from "./developer";
import { mountEvents } from "./events";
import { mountGithub } from "./github";
import { mountHttp } from "./http";
import { mountIncidents } from "./incidents";
import { mountIntegration } from "./integration";
import { type LandscapeSource, landscapeSource, mountLandscape } from "./landscape";
import { monitor } from "./monitor";
import { type AppEnv, addressOf, authenticate, type Platform } from "./platform";
import { mountPolicies, type PolicyApiDeps } from "./policies";
import { mountQueue } from "./queue";
import { mountReleases, type ReleaseApiDeps } from "./releases";
import { mountRetrofit } from "./retrofit";
import { mountReviews, type ReviewDeps } from "./reviews";
import { mountTests } from "./tests";

/**
 * The public API (/v1, OpenAPI 3.1 generated from zod): health, service metadata, the OpenAPI
 * document, accounts and tokens (P6), reviews (P4, P6), the eval report (P5), and the landscape,
 * dashboard, release preview and workspace events (P7), releases, the calendar, approval channels
 * and Slack's button presses (P8), the audit log with its anchors (P9), the clean-core advisor
 * (P10), and the Integration Suite and BTP governance (P11). Better Auth serves /api/auth.
 */

export const API_VERSION = "0.5.0";

const Health = z
  .object({
    status: z.literal("ok"),
    service: z.literal("api"),
    time: z.string().openapi({ example: "2026-12-15T10:00:00.000Z" }),
  })
  .openapi("Health");

const EvalReport = z.record(z.string(), z.unknown()).openapi("EvalReport", {
  description: "evals/published/latest.json: metrics, leaderboard, failures (plan E.6)",
});

const Meta = z
  .object({
    name: z.literal("TRiage"),
    version: z.string(),
    aiMode: z.enum(["auto", "offline", "replay", "record"]),
    docs: z.string(),
    /** Which sign-in options to show besides email, passkey and the visitor demo. */
    signIn: z.object({ github: z.boolean(), google: z.boolean(), passwordReset: z.boolean() }),
  })
  .openapi("Meta");

export interface AppOptions {
  aiMode?: "auto" | "offline" | "replay" | "record";
  /** OAuth providers configured for sign-in, and whether the server can email a reset link. */
  signIn?: { github: boolean; google: boolean; passwordReset: boolean } | undefined;
  /** Accounts, tokens, quotas and the database (P6). Reviews need it. */
  platform?: Platform | undefined;
  /** Mounts /v1/changes and /v1/reviews (P4, P6). */
  reviews?: ReviewDeps | undefined;
  /** The landscape the routes read, when the server shares it with its workflow activities. */
  land?: LandscapeSource | undefined;
  /** Mounts /v1/releases, /v1/approvals, /v1/calendar and /v1/integrations (P8). Needs reviews. */
  releases?: ReleaseApiDeps | undefined;
  /** Mounts /v1/audit (P9): the log, its verification, anchors, proofs and keys. */
  audit?: AuditApiDeps | undefined;
  /** Mounts /v1/policies (P9): the release policy's pack, versions, tests, backtests and decisions. */
  policies?: PolicyApiDeps | undefined;
  /**
   * Mounts the clean-core advisor (P10): /v1/clean-core, /v1/objects/{name}/clean-core,
   * /v1/packages/{name}/clean-core and /v1/changes/{id}/clean-core. Needs reviews.
   */
  cleanCore?: Omit<CleanCoreApiDeps, "version"> | undefined;
  /** Mounts /v1/evals/latest (P5): the latest published eval report, read on every request. */
  evals?: (() => Record<string, unknown> | undefined) | undefined;
}

export function createApp(options: AppOptions = {}) {
  const app = new OpenAPIHono<AppEnv>();
  const platform = options.platform;

  app.use("*", async (c, next) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Strict-Transport-Security", "max-age=31536000");
    c.header("Referrer-Policy", "no-referrer");
    if (c.req.path.startsWith("/v1/")) c.header("Cache-Control", "private, no-store");
    await next();
  });
  if (platform) monitor(app, platform.db);
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    if (err instanceof ServiceError)
      return c.json(
        { error: err.message, code: err.code, ...(err.details ? { details: err.details } : {}) },
        err.status,
        // Unavailable for now (a system's code still loading): when to ask again.
        err.status === 503 ? { "retry-after": "5" } : {},
      );
    // The client closed the request (499, as proxies log it): nobody reads the answer.
    if (err instanceof Error && err.name === "AbortError" && c.req.raw.signal.aborted)
      return new Response(null, { status: 499 });
    console.error("Request failed", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "internal error" }, 500);
  });

  app.openapi(
    createRoute({
      method: "get",
      path: "/healthz",
      tags: ["system"],
      summary: "Liveness check",
      responses: {
        200: { description: "The API process is up", content: { "application/json": { schema: Health } } },
      },
    }),
    (c) => c.json({ status: "ok" as const, service: "api" as const, time: new Date().toISOString() }, 200),
  );

  if (platform) {
    // Better Auth: email and password, OAuth, passkeys, TOTP, organizations, teams, invitations.
    app.on(["GET", "POST"], "/api/auth/*", (c) => {
      const headers = new Headers(c.req.raw.headers);
      headers.set(CLIENT_ADDRESS_HEADER, addressOf(c, platform.proxyHops));
      return platform.auth.handler(new Request(c.req.raw, { headers }));
    });
    app.use("/v1/*", authenticate(platform));
    mountHttp(app, platform);
  }

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/meta",
      tags: ["system"],
      summary: "Service name, version and AI mode",
      responses: {
        200: { description: "Service metadata", content: { "application/json": { schema: Meta } } },
      },
    }),
    (c) =>
      c.json(
        {
          name: "TRiage" as const,
          version: API_VERSION,
          aiMode: options.aiMode ?? "auto",
          docs: "/openapi.json",
          signIn: options.signIn ?? { github: false, google: false, passwordReset: false },
        },
        200,
      ),
  );

  if (platform) {
    platform.workflows ??= options.releases?.workflows;
    platform.bus ??= new MemoryBus();
    mountAccount(app, platform);
    mountBridge(app, platform);
    mountEvents(app, platform.bus);
    if (options.audit) mountAudit(app, platform, options.audit);
    if (options.policies) mountPolicies(app, platform, options.policies);
  }
  if (options.reviews) {
    if (!platform) throw new Error("reviews need the platform: every review is authorized and stored");
    const land = options.land ?? landscapeSource(options.reviews);
    mountLandscape(app, land, platform);
    mountDeveloper(app, platform, land, options.evals);
    mountAnalytics(app, platform, land);
    mountGithub(app, platform, land);
    mountQueue(app, platform, land);
    mountReviews(app, options.reviews, platform, land);
    mountIntegration(app, platform, land);
    mountRetrofit(app, platform, land, options.reviews.router, options.reviews.guardUrl);
    mountTests(app, platform, land);
    mountIncidents(app, platform, land, options.cleanCore?.advisor);
    if (options.releases) mountReleases(app, platform, land, options.releases);
    if (options.cleanCore)
      mountCleanCore(app, platform, land, { ...options.cleanCore, version: API_VERSION });
  }

  const evals = options.evals;
  if (evals)
    app.openapi(
      createRoute({
        method: "get",
        path: "/v1/evals/latest",
        tags: ["evals"],
        summary: "The latest published eval report",
        responses: {
          200: { description: "The report", content: { "application/json": { schema: EvalReport } } },
          404: {
            description: "Nothing published yet",
            content: { "application/json": { schema: z.object({ error: z.string() }) } },
          },
        },
      }),
      (c) => {
        const report = evals();
        return report ? c.json(report, 200) : c.json({ error: "no eval report published yet" }, 404);
      },
    );

  app.openAPIRegistry.registerComponent("securitySchemes", "token", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "trg_live_…",
    description: "A TRiage API token from Settings → API tokens (D.9).",
  });

  app.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "TRiage API",
      version: API_VERSION,
      description:
        "The agentic release gate for SAP. Deterministic checks decide; AI findings need verified citations. Authenticate with a TRiage API token (Authorization: Bearer trg_live_…) or a session cookie.",
    },
    security: [{ token: [] }],
  });

  app.get("/docs", Scalar({ url: "/openapi.json", persistAuth: false }));
  return app;
}
