import { isAbsolute, join } from "node:path";
import { serve } from "@hono/node-server";
import { aiFromEnv, KeyVault, loadRoles, parseKek, repoRoot, workspaceRouters } from "@triage/ai";
import { standinRouter } from "@triage/ai/testing";
import { loadDotEnv, loadEnv } from "@triage/config";
import { ensurePartitions, openDatabase } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { latestPublished } from "@triage/evals/published";
import { createAuth, PgKeyStore, purgeExpiredDemos, WorkspaceRouters } from "@triage/services";
import pino from "pino";
import { createApp } from "./app";

loadDotEnv();
const env = loadEnv("api");
const log = pino({ level: env.LOG_LEVEL, base: { service: "api" } });

// Development applies migrations on start; production runs `pnpm db:migrate` as a release step.
const database = await openDatabase(env.DATABASE_URL, {
  migrate: env.NODE_ENV !== "production" || process.env.TRIAGE_MIGRATE_ON_START === "1",
  migrateUrl: process.env.DATABASE_MIGRATE_URL || undefined,
});
const { db } = database;
log.info({ kind: database.kind }, "database ready");

const ai = aiFromEnv(process.env);
let router = ai.router;
let offlineReason = ai.reason;
if (router) log.info({ providers: ai.providers }, "AI providers configured");
else if (process.env.TRIAGE_AI_STANDIN === "1") {
  // Development only: a rule-based stand-in plays the model, labeled `standin` in every trace.
  router = (await standinRouter()).router;
  offlineReason = undefined;
  log.warn("TRIAGE_AI_STANDIN=1: reviews use the rule-based stand-in, not a real model");
} else
  log.warn(
    { reason: ai.reason },
    "no shared AI key: the gate decides alone unless a workspace brings its own key",
  );

const factory = workspaceRouters(process.env);
const models = env.TRIAGE_MODELS_FILE;
const vault = new KeyVault(parseKek(env.TRIAGE_MASTER_KEY), new PgKeyStore(db));
const both = (id?: string, secret?: string) =>
  id && secret ? { clientId: id, clientSecret: secret } : undefined;
const github = both(env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET);
const google = both(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
const auth = createAuth({
  db,
  secret: env.AUTH_SECRET,
  baseURL: env.TRIAGE_PUBLIC_URL,
  github,
  google,
  // Email arrives in P15. Until then a development server logs the link; production only says it couldn't send.
  sendLink: async (_to, url, purpose) => {
    if (env.NODE_ENV === "production") log.warn({ purpose }, "no email transport configured: link not sent");
    else log.info({ purpose }, `${purpose} link (development only): ${url}`);
  },
});

const app = createApp({
  aiMode: env.TRIAGE_AI_MODE,
  signIn: { github: Boolean(github), google: Boolean(google) },
  platform: {
    db,
    auth,
    vault,
    registry: factory?.registry ?? loadRoles(isAbsolute(models) ? models : join(repoRoot(), models)),
    routers: new WorkspaceRouters(vault, factory),
    env: process.env,
    trustedOrigins: [new URL(env.TRIAGE_PUBLIC_URL).origin, new URL(env.TRIAGE_API_URL).origin],
    proxyHops: env.TRIAGE_PROXY_HOPS,
  },
  reviews: {
    landscape: () => demoLandscape(),
    router,
    offlineReason,
    // Prompt Guard 2 only when apps/ml is deployed; the pattern screen runs either way.
    guardUrl: process.env.ML_URL ? env.ML_URL : undefined,
  },
  evals: () => latestPublished(),
});

// Hourly upkeep until the Temporal schedules of P8: next months' partitions, expired demo workspaces.
async function upkeep() {
  try {
    await ensurePartitions(db);
    const purged = await purgeExpiredDemos(db);
    if (purged.workspaces + purged.users > 0) log.info(purged, "expired demo workspaces purged");
  } catch (e) {
    log.error({ err: e }, "upkeep failed");
  }
}
await upkeep();
const timer = setInterval(upkeep, 3_600_000);
timer.unref();

const server = serve({ fetch: app.fetch, port: env.API_PORT, hostname: env.HOST }, (info) => {
  log.info({ port: info.port, host: env.HOST }, `api listening on http://${env.HOST}:${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log.info({ signal }, "shutting down");
    clearInterval(timer);
    server.close(() => void database.close().finally(() => process.exit(0)));
  });
}
