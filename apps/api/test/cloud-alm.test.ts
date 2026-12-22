import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { expect, it } from "vitest";
import { CloudAlm } from "../src/cloud-alm";

const projectId = "11111111-1111-4111-8111-111111111111";
it("supports tenant client credentials, caches tokens and keeps remote tasks read only", async () => {
  const calls: string[] = [];
  const client = new CloudAlm(
    {
      mode: "tenant",
      url: "https://test.eu10.alm.cloud.sap/api/calm-task/v1/",
      tokenUrl: "https://auth.example.test/oauth/token",
      clientId: "test",
      clientSecret: "s",
    },
    async (url, init) => {
      calls.push(String(url));
      if (String(url).endsWith("/token")) return Response.json({ access_token: "token", expires_in: 3600 });
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer token");
      return Response.json([]);
    },
  );
  await client.tasks(projectId);
  await client.tasks(projectId);
  expect(calls).toHaveLength(3);
  await expect(client.create({ title: "Example", projectId })).rejects.toThrow("Prism");
  const sandbox = new CloudAlm(
    { mode: "sandbox", url: "https://sandbox.api.sap.com/test/", apiKey: "demo" },
    async (_, init) => {
      expect(new Headers(init?.headers).get("apikey")).toBe("demo");
      return Response.json([]);
    },
  );
  expect(await sandbox.tasks(projectId)).toEqual([]);
});
it("creates and updates tasks against the same local OpenAPI contract under Prism", async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  server.close();
  await once(server, "close");
  const url = "http://127.0.0.1:" + port;
  const child = spawn(
    process.execPath,
    [
      "node_modules/@stoplight/prism-cli/dist/index.js",
      "mock",
      process.env.CALM_SPEC ?? "contracts/cloud-alm.local.json",
      "-h",
      "127.0.0.1",
      "-p",
      String(port),
      "--errors",
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  try {
    for (let i = 0; i < 120; i++) {
      if (child.exitCode !== null) throw new Error("Prism failed to start");
      if (await fetch(url).catch(() => false)) break;
      await pause(250);
    }
    const client = new CloudAlm({ mode: "prism", url });
    await client.tasks(projectId);
    await client.create({ projectId, title: "Transport review" });
    await client.update(projectId, { title: "Reviewed" });
    await expect(client.create({ projectId, title: "" })).rejects.toThrow();
  } finally {
    child.kill();
  }
}, 60000);
