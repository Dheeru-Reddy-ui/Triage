import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { serve } from "@hono/node-server";
import { aiFromEnv, KeyVault, loadRoles, parseKek, repoRoot, workspaceRouters } from "@triage/ai";
import { standinRouter } from "@triage/ai/testing";
import { loadDotEnv, loadEnv } from "@triage/config";
import { warmTarget } from "@triage/core";
import { ensurePartitions, openDatabase } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { latestPublished } from "@triage/evals/published";
import { prepareReview, realLandscape } from "@triage/ingest";
import { createAuth, createBus, PgKeyStore, purgeExpiredDemos, WorkspaceRouters } from "@triage/services";
import pino from "pino";
import { createApp } from "./app";
import type { ReviewDeps } from "./reviews";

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

// The landscape every workspace reads until it connects its own systems (P7): the Kestrel sample, plus
// the replayed history of five open-source abapGit repositories when data/catalog has been built.
const sample = demoLandscape();
const catalog = join(repoRoot(), "data", "catalog", "abap.json");
const useReal = env.TRIAGE_LANDSCAPE === "real" || (env.TRIAGE_LANDSCAPE === "auto" && existsSync(catalog));
let landscape: ReviewDeps["landscape"] = () => sample;
let prepare: ReviewDeps["prepare"];
let about = "the Kestrel Retail sample landscape";
if (useReal) {
  const real = realLandscape(sample);
  const repos = real.catalog.repos.length;
  about = `the Kestrel Retail sample with the history of ${repos} open-source abapGit repositories replayed as ${real.catalog.transports.length.toLocaleString("en")} transports`;
  landscape = () => real.landscape;
  const loaded = new Map<string, Promise<void>>();
  prepare = (target) => {
    let p = loaded.get(target);
    if (!p) {
      p = prepareReview(real, target).then(async (n) => {
        log.info({ target, versions: n }, "real code loaded");
        // Parse the system once, yielding as it goes, so neither the first review nor a release
        // simulation parses it while other requests wait.
        const started = performance.now();
        const files = await warmTarget(real.landscape, target);
        log.info({ target, files, ms: Math.round(performance.now() - started) }, "code parsed for reviews");
      });
      loaded.set(target, p);
    }
    return p;
  };
  // Load QA's and production's code in the background, so the first review doesn't wait for it.
  for (const s of real.landscape.systems)
    if (s.role === "QAS" || s.role === "PRD")
      void prepare(s.sid).catch((e) => log.error({ err: e }, "loading code failed"));
  log.info(
    { transports: real.landscape.transports.length },
    "landscape: Kestrel sample plus replayed history",
  );
}

const bus = createBus(env.VALKEY_URL, (e) => log.warn({ err: e }, "valkey"));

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
    bus,
  },
  reviews: {
    landscape,
    prepare,
    about,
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
    server.close(
      () => void Promise.allSettled([bus.close(), database.close()]).finally(() => process.exit(0)),
    );
  });
}
