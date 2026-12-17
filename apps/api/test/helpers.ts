import { join } from "node:path";
import { KeyVault, loadRoles, repoRoot, type WorkspaceRouterFactory } from "@triage/ai";
import { createToken, PgKeyStore, type SlidingWindowLimiter, WorkspaceRouters } from "@triage/services";
import {
  cookiesOf,
  type Session,
  TEST_ORIGIN,
  type TestPlatform,
  testPlatform,
} from "@triage/services/testing";
import { type AppOptions, createApp } from "../src/app";
import type { Platform } from "../src/platform";

export const registry = loadRoles(join(repoRoot(), "infra/gateway/roles.yaml"));

export interface Harness {
  t: TestPlatform;
  platform: Platform;
  app: ReturnType<typeof createApp>;
  /** A request through the whole app, as a session (cookies) or with a token. */
  req(
    method: string,
    path: string,
    opts?: { body?: unknown; as?: Session | string; headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<Response>;
  token(workspaceId: string, userId: string, scopes: string[], rate?: number): Promise<string>;
}

export async function harness(
  options: Omit<AppOptions, "platform"> = {},
  extra: {
    factory?: WorkspaceRouterFactory;
    fetch?: typeof fetch;
    limiter?: SlidingWindowLimiter;
    platform?: Partial<Platform>;
  } = {},
): Promise<Harness> {
  const t = await testPlatform();
  const vault = new KeyVault(Buffer.alloc(32, 3), new PgKeyStore(t.db));
  const platform: Platform = {
    db: t.db,
    auth: t.auth,
    vault,
    registry,
    routers: new WorkspaceRouters(vault, extra.factory),
    fetch: extra.fetch,
    limiter: extra.limiter,
    trustedOrigins: [TEST_ORIGIN],
    ...extra.platform,
  };
  const app = createApp({ ...options, platform });
  return {
    t,
    platform,
    app,
    req: async (method, path, opts = {}) => {
      const headers: Record<string, string> = { ...opts.headers };
      if (opts.body !== undefined) headers["content-type"] = "application/json";
      if (typeof opts.as === "string") headers.authorization = `Bearer ${opts.as}`;
      else if (opts.as) headers.cookie = opts.as.headers.get("cookie") ?? "";
      if (path.startsWith("/api/auth")) headers.origin ??= TEST_ORIGIN;
      return app.request(path, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
    },
    token: async (workspaceId, userId, scopes, rate) =>
      (
        await createToken(t.db, {
          workspaceId,
          name: "test",
          scopes,
          userId,
          role: "admin",
          ratePerMinute: rate,
        })
      ).token,
  };
}

export { cookiesOf, type Session, TEST_ORIGIN };

export function parseSse(text: string): Array<{ event: string; data: unknown }> {
  return text
    .split("\n\n")
    .filter((b) => b.trim())
    .map((block) => {
      const field = (name: string) =>
        block
          .split("\n")
          .filter((l) => l.startsWith(`${name}:`))
          .map((l) => l.slice(name.length + 1).trimStart())
          .join("\n");
      return { event: field("event"), data: JSON.parse(field("data")) };
    });
}
