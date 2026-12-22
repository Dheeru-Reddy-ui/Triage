import { isAbsolute, join } from "node:path";
import { serve } from "@hono/node-server";
import { aiFromEnv, KeyVault, loadRoles, parseKek, repoRoot, workspaceRouters } from "@triage/ai";
import { standinRouter } from "@triage/ai/testing";
import { loadDotEnv, loadEnv } from "@triage/config";
import { ensurePartitions, openDatabase, schema } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { latestPublished } from "@triage/evals/published";
import { landscapeSource, loadCleanCoreCatalog, servedLandscape } from "@triage/ingest";
import {
  anchorAll,
  auditVaultFrom,
  CleanCore,
  createAuth,
  createBus,
  createPolicyEngine,
  dispatchWebhooks,
  PgKeyStore,
  PgWorkflowStore,
  purgeExpiredDemos,
  releaseRuntime,
  smtpMailer,
  type WorkflowClient,
  WorkspaceRouters,
  webAuthnFor,
} from "@triage/services";
import { Engine } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import pino from "pino";
import { runAnalytics } from "./analytics";
import { createApp } from "./app";
import { bridgeSockets } from "./bridge";
import { consumeReview } from "./queue";

loadDotEnv();
const env = loadEnv("api");
const log = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: [
      "authorization",
      "cookie",
      "password",
      "apiKey",
      "secret",
      "token",
      "*.authorization",
      "*.cookie",
      "*.password",
      "*.apiKey",
      "*.secret",
      "*.token",
      "req.headers.authorization",
      "req.headers.cookie",
    ],
    remove: true,
  },
  serializers: { err: (err: unknown) => ({ type: err instanceof Error ? err.name : "Error" }) },
  base: { service: "api" },
});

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
const digestMail = env.SMTP_URL ? smtpMailer(env.SMTP_URL) : undefined;
const auth = createAuth({
  db,
  secret: env.AUTH_SECRET,
  baseURL: env.TRIAGE_PUBLIC_URL,
  github,
  google,
  sendLink: async (to, url, purpose) => {
    if (purpose === "verify") {
      if (!digestMail) throw new Error("Email verification is disabled");
      const text = "Verify your TRiage email address by opening this link:\n" + url;
      await digestMail({
        to: [to],
        subject: "Verify your TRiage email address",
        text,
        html:
          "<pre>" + text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</pre>",
      });
      return;
    }
    if (env.NODE_ENV === "production") log.warn({ purpose }, "no email transport configured: link not sent");
    else log.info({ purpose }, "no email transport configured");
  },
});

// The landscape every workspace reads until it connects its own systems (P7): the Kestrel sample, plus
// the replayed history of five open-source abapGit repositories when data/catalog has been built.
const served = servedLandscape(demoLandscape(), {
  mode: env.TRIAGE_LANDSCAPE,
  root: repoRoot(),
  log,
  preload: true,
});
const { landscape, prepare, history, about } = served;

const bus = createBus(env.VALKEY_URL, (e) => log.warn({ err: e }, "valkey"));

// One landscape index for the routes and the release activities.
const land = landscapeSource({ landscape, prepare, history, about });

// SAP's Cloudification Repository (P10, ADR-028): clean-core levels when data/catalog has it.
const crCatalog = loadCleanCoreCatalog(repoRoot());
const cleanCore = crCatalog ? new CleanCore(crCatalog, crCatalog.commit) : undefined;
if (crCatalog) log.info({ entries: crCatalog.size, commit: crCatalog.commit }, "clean-core catalog loaded");
else
  log.warn(
    {},
    "no Cloudification Repository in data/catalog: clean-core levels are off (pnpm ingest builds it)",
  );

// The release policy (P9, ADR-025): one engine for the routes and the policy stage, so a workspace's
// pack compiles once.
const policy = createPolicyEngine();

// Release workflows (P8, ADR-023). The API records starts and signals; TRiage's engine runs them here
// (embedded, development) or on apps/worker (worker), or Temporal runs them (temporal).
const runtime = releaseRuntime({
  db,
  landscape: () => land.index(),
  prepare: (s) => land.prepare(s),
  bus,
  authSecret: env.AUTH_SECRET,
  webUrl: env.TRIAGE_PUBLIC_URL,
  slackToken: env.SLACK_BOT_TOKEN,
  smtpUrl: env.SMTP_URL,
  openSecret: (ws, label, sealed) => vault.openFor(ws, label, sealed),
  policy,
  cleanCore,
});
const engine = new Engine({
  store: new PgWorkflowStore(db),
  workflows: releaseWorkflows,
  activities: runtime.activities,
  owner: `api-${process.pid}`,
  log: (msg, data) => log.info(data ?? {}, msg),
});
const stopEngine = env.TRIAGE_WORKFLOWS === "embedded" ? engine.loop(1_000) : undefined;
let workflows: WorkflowClient = engine;
if (env.TRIAGE_WORKFLOWS === "temporal") {
  const { connectTemporal, temporalWorkflows } = await import("@triage/workflows/temporal/client");
  const client = await connectTemporal({ address: env.TEMPORAL_ADDRESS, namespace: env.TEMPORAL_NAMESPACE });
  workflows = temporalWorkflows(client, env.TEMPORAL_TASK_QUEUE);
}
log.info({ workflows: env.TRIAGE_WORKFLOWS }, "release workflows");

// TRiage's Ed25519 key signs the audit anchors and evidence packs (P9, ADR-024). Rekor only when
// TRIAGE_REKOR_ENABLED is true.
const auditVault = await auditVaultFrom({
  seed: env.TRIAGE_SIGNING_SEED,
  trusted: env.TRIAGE_TRUSTED_KEYS,
  rekorEnabled: env.TRIAGE_REKOR_ENABLED === "true",
  rekorUrl: env.REKOR_URL,
  rekorPublicKey: env.TRIAGE_REKOR_PUBLIC_KEY,
});
log.info({ key: auditVault.key.id, rekor: auditVault.rekor?.url ?? "off" }, "audit signing key");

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
    cleanCore: crCatalog,
  },
  land,
  releases: {
    workflows,
    linkKey: runtime.links.key,
    slackSigningSecret: env.SLACK_SIGNING_SECRET,
    server: { slack: Boolean(env.SLACK_BOT_TOKEN), email: Boolean(env.SMTP_URL) },
    policy,
    // Passkeys are registered for the web app's host (Better Auth's relying party): approvals too.
    webauthn: webAuthnFor(env.TRIAGE_PUBLIC_URL),
    vault: auditVault,
  },
  audit: { vault: auditVault, router },
  policies: { engine: policy },
  cleanCore: { advisor: cleanCore, router },
  evals: () => latestPublished(),
});

// Hourly upkeep: next months' partitions, expired demo workspaces, and each workspace's daily audit
// anchor (P9: once a day, for the events since the last one).
async function upkeep() {
  try {
    await ensurePartitions(db);
    const purged = await purgeExpiredDemos(db);
    if (purged.workspaces + purged.users > 0) log.info(purged, "expired demo workspaces purged");
    for (const ws of await db.select({ id: schema.workspaces.id }).from(schema.workspaces))
      await dispatchWebhooks(db, ws.id, workflows);
    const anchors = await anchorAll(db, auditVault);
    if (anchors.anchored + anchors.failed > 0) log.info(anchors, "audit anchors");
  } catch (e) {
    log.error({ err: e }, "upkeep failed");
  }
}
await upkeep();
const timer = setInterval(upkeep, 3_600_000);
let scanning = false;
async function scheduledAnalytics() {
  if (scanning) return;
  scanning = true;
  try {
    for (const ws of await db.select({ id: schema.workspaces.id }).from(schema.workspaces)) {
      try {
        const failures = await runAnalytics(db, land, ws.id, new Date(), digestMail);
        if (failures) log.warn({ workspace: ws.id, failures }, "weekly digest delivery failed");
      } catch {
        log.error({ workspace: ws.id }, "workspace analytics failed");
      }
    }
  } catch {
    log.error("analytics schedule failed");
  } finally {
    scanning = false;
  }
}
void scheduledAnalytics();
const analyticsTimer = setInterval(scheduledAnalytics, 3_600_000);
analyticsTimer.unref();
timer.unref();

let draining: Promise<void> | undefined;
let stopping = false;
async function drain() {
  for (const ws of await db.select({ id: schema.workspaces.id }).from(schema.workspaces)) {
    try {
      for (let i = 0; i < 10 && !stopping; i++) if (!(await consumeReview(db, land, ws.id))) break;
    } catch {
      log.error({ workspace: ws.id }, "review queue unavailable");
    }
  }
}
const queueTimer = setInterval(() => {
  draining ??= drain()
    .catch(() => log.error("queue poll failed"))
    .finally(() => {
      draining = undefined;
    });
}, 2000);
queueTimer.unref();
const sockets = bridgeSockets();
const server = serve(
  { websocket: { server: sockets }, fetch: app.fetch, port: env.API_PORT, hostname: env.HOST },
  (info) => {
    log.info({ port: info.port, host: env.HOST }, `api listening on http://${env.HOST}:${info.port}`);
  },
);
// The web app's proxy keeps connections to the API open between calls and drops an idle one after
// about 5 s, as Node does here by default: a call that reuses one just as the API closes it fails
// (ECONNRESET), more often while the API is busy. Keeping idle connections longer here leaves the
// closing to the client.
if ("keepAliveTimeout" in server) {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log.info({ signal }, "shutting down");
    stopping = true;
    clearInterval(queueTimer);
    clearInterval(timer);
    clearInterval(analyticsTimer);
    for (const socket of sockets.clients) socket.terminate();
    server.close(
      () =>
        void (stopEngine?.() ?? Promise.resolve())
          .then(() => draining)
          .then(() => Promise.allSettled([bus.close(), database.close()]))
          .finally(() => process.exit(0)),
    );
  });
}
