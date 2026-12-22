import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { landscapeSource } from "@triage/ingest";
import { consumeReview } from "../src/queue";
import { harness } from "../test/helpers";

const sample = demoLandscape();
const reviews = { landscape: () => sample };
const h = await harness({ reviews });
const linux = process.platform === "linux";
const server = serve({
  port: 0,
  hostname: linux ? "127.0.0.1" : "0.0.0.0",
  fetch: (req) => {
    if (!/^\/v1\/reviews\/queue(\/[a-f0-9-]+)?$/.test(new URL(req.url).pathname))
      return new Response(null, { status: 404 });
    return h.app.fetch(req);
  },
});
try {
  const user = await h.t.signUp("load@acme.test");
  const ws = await h.t.createOrg(user, "Load");
  const TOKEN = await h.token(ws.workspaceId, user.userId, ["reviews:write", "reviews:read"], 600);
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("missing port");
  const BASE = "http://" + (linux ? "127.0.0.1" : "host.docker.internal") + ":" + addr.port;
  const script = readFileSync(new URL("./queue.k6.js", import.meta.url));
  const child = spawn(
    "docker",
    [
      "run",
      "--rm",
      "-i",
      ...(linux ? ["--network", "host"] : []),
      "-e",
      "TOKEN",
      "-e",
      "BASE",
      "grafana/k6@sha256:3d8e5c7f1d53ec59408c2ffbd9943602a0985ffcbd4a2430ec00f3ffca89796e",
      "run",
      "-",
    ],
    { env: { ...process.env, TOKEN, BASE }, stdio: ["pipe", "inherit", "inherit"] },
  );
  child.stdin.end(script);
  const code = await new Promise((resolve) => {
    child.once("error", () => resolve(1));
    child.once("close", resolve);
  });
  const rows = () => withWorkspace(h.t.db, ws.workspaceId, (tx) => tx.select().from(schema.reviewJobs));
  if ((await rows()).length !== 100) throw Error("Queue size mismatch");
  const land = landscapeSource(reviews);
  for (let i = 0; i < 100; i++)
    if (!(await consumeReview(h.t.db, land, ws.workspaceId))) throw Error("Queue stalled");
  const ids = (await rows()).map((r) => r.reviewId);
  if (ids.includes(null) || new Set(ids).size !== 100) throw Error("Missing or duplicate review");
  console.log("100 distinct completed reviews");
  if (code !== 0) throw Error("k6 thresholds failed");
} finally {
  server.close();
  await h.t.close();
}
