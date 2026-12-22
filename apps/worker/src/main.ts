/**
 * apps/worker (plan P8, ADR-023): runs the release workflows the API starts. With
 * TRIAGE_WORKFLOWS=worker it runs TRiage's engine on the Postgres the API shares (any number of
 * workers: leases keep each run on one); with temporal it polls a Temporal cluster's task queue.
 * With embedded the API runs them itself and this process has nothing to do.
 */
import { hostname } from "node:os";
import { KeyVault, parseKek } from "@triage/ai";
import { loadDotEnv, loadEnv } from "@triage/config";
import { openDatabase } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { landscapeSource, repoRoot, servedLandscape } from "@triage/ingest";
import { createBus, PgKeyStore, PgWorkflowStore, releaseRuntime } from "@triage/services";
import { Engine } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import pino from "pino";

loadDotEnv();
const env = loadEnv("worker");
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
  base: { service: "worker" },
});

if (env.TRIAGE_WORKFLOWS === "embedded" || env.TRIAGE_WORKFLOWS === "off") {
  log.info(
    { workflows: env.TRIAGE_WORKFLOWS },
    env.TRIAGE_WORKFLOWS === "embedded"
      ? "release workflows run in the API (TRIAGE_WORKFLOWS=embedded): nothing to do here"
      : "release workflows are off (TRIAGE_WORKFLOWS=off)",
  );
  process.exit(0);
}
if (env.DATABASE_URL.startsWith("pglite:")) {
  log.error(
    "apps/worker shares the API's database, which an embedded PGlite database can't do: use postgres://…, or let the API run the workflows (TRIAGE_WORKFLOWS=embedded)",
  );
  process.exit(1);
}

// The API applies migrations; the worker only connects.
const database = await openDatabase(env.DATABASE_URL, { migrate: false });
const { db } = database;
const vault = new KeyVault(parseKek(env.TRIAGE_MASTER_KEY), new PgKeyStore(db));
const bus = createBus(env.VALKEY_URL, (e) => log.warn({ err: e }, "valkey"));
if (!env.VALKEY_URL)
  log.warn(
    "no VALKEY_URL: the API's live screens learn of release progress from this worker only when they reload",
  );

const land = landscapeSource(
  servedLandscape(demoLandscape(), { mode: env.TRIAGE_LANDSCAPE, root: repoRoot(), log }),
);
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
});

let stop: () => Promise<void>;
if (env.TRIAGE_WORKFLOWS === "worker") {
  const engine = new Engine({
    store: new PgWorkflowStore(db),
    workflows: releaseWorkflows,
    activities: runtime.activities,
    owner: `worker-${hostname()}-${process.pid}`,
    log: (msg, data) => log.info(data ?? {}, msg),
  });
  stop = engine.loop(1_000);
  log.info({ owner: engine.owner }, "running release workflows on TRiage's engine");
} else {
  const { runTemporalWorker } = await import("./temporal");
  stop = await runTemporalWorker({
    address: env.TEMPORAL_ADDRESS,
    namespace: env.TEMPORAL_NAMESPACE,
    taskQueue: env.TEMPORAL_TASK_QUEUE,
    activities: runtime.activities,
  });
  log.info(
    { address: env.TEMPORAL_ADDRESS, taskQueue: env.TEMPORAL_TASK_QUEUE },
    "polling Temporal for release workflows",
  );
}

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    log.info({ signal }, "shutting down");
    void stop()
      .then(() => Promise.allSettled([bus.close(), database.close()]))
      .finally(() => process.exit(0));
  });
