import { once } from "node:events";
import { serve } from "@hono/node-server";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { setPlan } from "@triage/services";
import { expect, it } from "vitest";
import type { Reader } from "../../bridge/src/adt";
import { connect, exchange, poll } from "../../bridge/src/agent";
import { bridgeSockets } from "../src/bridge";
import { harness } from "./helpers";

it("enrolls only enterprise admins, reviews a DEV edit against two shadows once and revokes open sockets", async () => {
  const h = await harness({ reviews: { landscape: () => demoLandscape() } });
  const sockets = bridgeSockets();
  const server = serve({
    fetch: h.app.fetch,
    hostname: "127.0.0.1",
    port: 0,
    websocket: { server: sockets },
  });
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No listener");
    const user = await h.t.signUp("admin@bridge.test");
    const org = await h.t.createOrg(user, "Bridge Test");
    const other = await h.t.signUp("other@bridge.test");
    await h.t.createOrg(other, "Other");
    const cases = Array.from({ length: 20 }, (_, i) => ({
      transport: "D01K" + String(900000 + i),
      expected: "BLOCK",
    }));
    const body = { system: "D01", package: "ZTEAM", cases };
    const enroll = () => h.req("POST", "/v1/bridge", { as: user, body });
    expect((await enroll()).status).toBe(403);
    await setPlan(h.t.db, org.organizationId, "enterprise");
    expect(
      (await h.req("POST", "/v1/bridge", { as: user, body: { ...body, cases: cases.slice(0, 2) } })).status,
    ).toBe(400);
    const res = await enroll();
    expect(res.status).toBe(200);
    const { token, id } = (await res.json()) as { token: string; id: string };
    const socket = connect(new URL("ws://127.0.0.1:" + address.port + "/bridge/connect"), token);
    await once(socket, "open");
    await exchange(socket, { type: "ping" });
    const qa = {
      capturedAt: new Date().toISOString(),
      components: {},
      objects: { "PROG:ZAPP": "REPORT zapp. WRITE 1." },
    };
    const settings = {
      system: "D01",
      package: "ZTEAM",
      transports: cases.map((c) => c.transport),
      qa,
      prod: { ...qa, objects: {} },
      variant: "DEFAULT",
    };
    let source = "REPORT zapp. WRITE 2.";
    const modified = Date.now() - 1000;
    const reader = {
      objectStructure: async () => ({ metaData: { "adtcore:name": "ZAPP", "adtcore:changedAt": modified } }),
      transportDetails: async (n: string) => ({
        "tm:number": n,
        "tm:owner": "BASIS",
        "tm:status": "R",
        tasks: [],
        objects: [{ "tm:pgmid": "R3TR", "tm:type": "PROG", "tm:name": "ZAPP" }],
      }),
      searchObject: async () => [
        {
          "adtcore:name": "ZAPP",
          "adtcore:uri": "/sap/bc/adt/programs/programs/zapp",
          "adtcore:packageName": "ZTEAM",
        },
      ],
      getObjectSource: async () => source,
      atcCheckVariant: async () => "CHECK",
      createAtcRun: async () => ({ id: "RUN", infos: [] }),
      atcWorklists: async () => ({
        id: "RUN",
        objectSetIsComplete: true,
        objects: [{ findings: [{ priority: 1 }] }],
      }),
      unitTestRun: async () => [],
    } as unknown as Reader;
    const seen = new Map<string, string>();
    const send = () => poll(reader, settings, seen, (r) => exchange(socket, r));
    await send();
    expect(seen.size).toBe(20);
    settings.transports = ["D01K900000"];
    seen.clear();
    await send();
    source = "REPORT zapp. WRITE 3.";
    await send();
    const output = (await (await h.req("GET", "/v1/bridge", { as: user })).json()) as {
      agents: { results: { actual: string; ms: number }[] }[];
      recent: { qa: string; prod: string }[];
    };
    expect(output.recent).toHaveLength(21);
    expect(output.agents[0]?.results).toHaveLength(20);
    expect(output.agents[0]?.results.every((r) => r.actual === "BLOCK" && r.ms >= 1000 && r.ms < 60000)).toBe(
      true,
    );
    expect(JSON.stringify(output)).not.toContain(token);
    for (const rid of [output.recent[0]?.qa, output.recent[0]?.prod]) {
      expect((await h.req("GET", "/v1/reviews/" + rid, { as: user })).status).toBe(200);
      expect((await h.req("GET", "/v1/reviews/" + rid, { as: other })).status).toBe(404);
    }
    expect(await (await h.req("GET", "/v1/bridge", { as: other })).json()).toEqual({
      agents: [],
      recent: [],
    });
    expect(
      await withWorkspace(h.t.db, org.workspaceId, (tx) =>
        tx.select({ id: schema.reviews.id }).from(schema.reviews),
      ),
    ).toHaveLength(42);
    expect((await h.req("DELETE", "/v1/bridge/" + id, { as: user })).status).toBe(200);
    await expect(exchange(socket, { type: "ping" })).rejects.toThrow();
  } finally {
    for (const s of sockets.clients) s.terminate();
    server.close();
    await h.t.close();
  }
}, 90000);
