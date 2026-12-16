import { serve } from "@hono/node-server";
import { aiFromEnv } from "@triage/ai";
import { standinRouter } from "@triage/ai/testing";
import { loadDotEnv, loadEnv } from "@triage/config";
import { demoLandscape } from "@triage/evals/demo";
import { latestPublished } from "@triage/evals/published";
import pino from "pino";
import { createApp } from "./app";

loadDotEnv();
const env = loadEnv("api");
const log = pino({ level: env.LOG_LEVEL, base: { service: "api" } });
const ai = aiFromEnv(process.env);
let router = ai.router;
let offlineReason = ai.reason;
if (router) log.info({ providers: ai.providers }, "AI providers configured");
else if (process.env.TRIAGE_AI_STANDIN === "1") {
  // Development only: a rule-based stand-in plays the model, labeled `standin` in every trace.
  router = (await standinRouter()).router;
  offlineReason = undefined;
  log.warn("TRIAGE_AI_STANDIN=1: reviews use the rule-based stand-in, not a real model");
} else log.warn({ reason: ai.reason }, "AI explanation unavailable: the gate decides alone");
const app = createApp({
  aiMode: env.TRIAGE_AI_MODE,
  reviews: {
    landscape: () => demoLandscape(),
    router,
    offlineReason,
    // Prompt Guard 2 only when apps/ml is deployed; the pattern screen runs either way.
    guardUrl: process.env.ML_URL ? env.ML_URL : undefined,
  },
  evals: () => latestPublished(),
});

const server = serve({ fetch: app.fetch, port: env.API_PORT, hostname: env.HOST }, (info) => {
  log.info({ port: info.port, host: env.HOST }, `api listening on http://${env.HOST}:${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log.info({ signal }, "shutting down");
    server.close(() => process.exit(0));
  });
}
