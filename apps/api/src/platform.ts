import { getConnInfo } from "@hono/node-server/conninfo";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { KeyVault, RoleRegistry } from "@triage/ai";
import type { Db } from "@triage/db";
import {
  type Auth,
  type EventBus,
  type Principal,
  resolvePrincipal,
  ServiceError,
  SlidingWindowLimiter,
  type WorkspaceRouters,
} from "@triage/services";
import type { Context, MiddlewareHandler } from "hono";

/**
 * What the platform routes need (plan P6): the database (always as the RLS-bound app role), Better
 * Auth, the key vault, the per-workspace routers and the rate limiter.
 */
export interface Platform {
  db: Db;
  github?: import("./github").Installation;
  workflows?: import("@triage/services").WorkflowClient;
  auth: Auth;
  vault: KeyVault;
  /** Roles and providers, to check a pasted key with one call. */
  registry: RoleRegistry;
  routers: WorkspaceRouters;
  limiter?: SlidingWindowLimiter;
  /** Origins a signed-in browser may send state-changing requests from (the web app's). */
  trustedOrigins?: string[];
  /** Proxies in front of the API that append to X-Forwarded-For (TRIAGE_PROXY_HOPS). */
  proxyHops?: number;
  /** Requests a minute for a signed-in user and for an address with no credentials. */
  limits?: { user?: number; anonymous?: number };
  /** Key validation calls (tests pass a fake). */
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  /** Workspace events for open screens (P7): in memory, or Valkey pub/sub across replicas. */
  bus?: EventBus;
}

export type AppEnv = { Variables: { principal: Principal | undefined } };
export type App = OpenAPIHono<AppEnv>;

export function principalOf(c: Context<AppEnv>): Principal | undefined {
  return c.get("principal");
}

/**
 * The client's address: the connection's peer, or, behind `hops` trusted proxies, the X-Forwarded-For
 * entry the outermost of them appended. Entries further left were written by the client and are ignored.
 */
export function addressOf(c: Context, hops = 0): string {
  let peer: string;
  try {
    peer = getConnInfo(c).remote.address ?? "unknown";
  } catch {
    peer = "local";
  }
  if (hops <= 0) return peer;
  const chain = (c.req.header("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return chain.length >= hops ? (chain[chain.length - hops] as string) : peer;
}

/**
 * Resolves who is calling and applies the sliding-window limits: per token (its own rate), per user,
 * and per address for requests without credentials. Bad credentials are a 401, never anonymous.
 */
export function authenticate(platform: Platform): MiddlewareHandler<AppEnv> {
  const limiter = platform.limiter ?? new SlidingWindowLimiter();
  return async (c, next) => {
    let principal: Principal | undefined;
    try {
      principal = await resolvePrincipal(platform, c.req.raw.headers);
    } catch (e) {
      if (e instanceof ServiceError) return c.json({ error: e.message, code: e.code }, e.status);
      throw e;
    }
    c.set("principal", principal);
    // Session cookies ride along on cross-site navigations (SameSite=Lax allows top-level GETs), so a
    // signed-in browser request must come from the app itself; tokens aren't ambient and skip this.
    if (principal?.kind === "user") {
      const origin = c.req.header("origin");
      const unsafe = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);
      if (
        c.req.header("sec-fetch-site") === "cross-site" ||
        (unsafe && origin === undefined && c.req.header("sec-fetch-site") === "same-site") ||
        (unsafe && origin !== undefined && !(platform.trustedOrigins ?? []).includes(origin))
      )
        return c.json({ error: "cross-site request refused", code: "cross_site" }, 403);
    }
    const [key, limit] =
      principal?.kind === "token"
        ? [`token:${principal.token.id}`, principal.token.ratePerMinute]
        : principal
          ? [`user:${principal.user.id}`, platform.limits?.user ?? 300]
          : [`addr:${addressOf(c, platform.proxyHops)}`, platform.limits?.anonymous ?? 120];
    const d = limiter.hit(key, limit);
    c.header("RateLimit-Limit", String(d.limit));
    c.header("RateLimit-Remaining", String(d.remaining));
    c.header("RateLimit-Reset", String(Math.max(0, Math.ceil((d.resetMs - Date.now()) / 1000))));
    if (!d.ok) {
      c.header("Retry-After", String(Math.ceil(d.retryAfterMs / 1000)));
      return c.json({ error: `rate limit: ${d.limit} requests a minute`, code: "rate_limited" }, 429);
    }
    await next();
  };
}
