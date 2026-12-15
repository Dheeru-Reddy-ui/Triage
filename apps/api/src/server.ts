import { serve } from "@hono/node-server";
import { loadDotEnv, loadEnv } from "@triage/config";
import pino from "pino";
import { createApp } from "./app";

loadDotEnv();
const env = loadEnv("api");
const log = pino({ level: env.LOG_LEVEL, base: { service: "api" } });
const app = createApp({ aiMode: env.TRIAGE_AI_MODE });

const server = serve({ fetch: app.fetch, port: env.API_PORT, hostname: env.HOST }, (info) => {
  log.info({ port: info.port, host: env.HOST }, `api listening on http://${env.HOST}:${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log.info({ signal }, "shutting down");
    server.close(() => process.exit(0));
  });
}
