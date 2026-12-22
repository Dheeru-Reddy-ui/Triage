import { once } from "node:events";
import { serve } from "@hono/node-server";
import { demoLandscape } from "@triage/evals/demo";
import { harness } from "../test/helpers";

const h = await harness({
  reviews: { landscape: () => demoLandscape() },
  releases: { workflows: { start: async () => true, signal: async () => {} }, linkKey: Buffer.alloc(32, 5) },
});
const user = await h.t.signUp("contracts@acme.test");
const ws = await h.t.createOrg(user, "Contract checks");
const token = await h.token(ws.workspaceId, user.userId, [
  "reviews:write",
  "changes:read",
  "changes:write",
  "reviews:read",
  "releases:read",
  "evals:read",
]);
const server = serve({ fetch: h.app.fetch, hostname: "127.0.0.1", port: 0 });
await once(server, "listening");
const { spawn } = await import("node:child_process");
const child = spawn(process.env.PYTHON ?? "python", ["scripts/contracts.py"], {
  env: {
    ...process.env,
    TRIAGE_TEST_TOKEN: token,
    TRIAGE_TEST_PORT: String((server.address() as { port: number }).port),
  },
  windowsHide: true,
  stdio: "inherit",
});
try {
  const [code] = await once(child, "exit");
  process.exitCode = Number(code ?? 1);
} finally {
  server.close();
  await h.t.close();
}
