import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { ADTClient } from "abap-adt-api";
import { expect, it, vi } from "vitest";
import { mutate, type Reader, readChange, runChecks } from "../src/adt.js";
import { endpoint, poll } from "../src/agent.js";
import { type Report, report, scope } from "../src/protocol.js";

const settings = scope.parse({ system: "D01", package: "ZTEAM", transports: ["D01K900001"] });
const id = settings.transports[0]!;
it("rejects arbitrary destinations and out-of-scope watches", () => {
  expect(() => endpoint("ws://example.org/bridge/connect")).toThrow();
  expect(() => endpoint("wss://example.org/bridge/connect?token=123")).toThrow();
  expect(() => scope.parse({ ...settings, transports: ["P01K900001"] })).toThrow();
  expect(() => report.parse({ type: "release", transport: id })).toThrow();
});
it("uses the pinned ADT client against loopback and requires exact consent for each write", async () => {
  const calls: string[] = [];
  let pkg = "ZTEAM";
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace("/sap/bc/adt/", "");
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push(path);
    res.setHeader("x-csrf-token", "fixture");
    res.setHeader("Content-Type", "application/xml");
    switch (path) {
      case "compatibility/graph":
        return res.end("<graph/>");
      case "cts/transportrequests/" + id:
        return res.end(
          '<tm:root><tm:request tm:number="D01K900001" tm:owner="TEST" tm:status="D"><tm:task tm:number="D01K900002" tm:owner="TEST" tm:status="R"><tm:abap_object tm:pgmid="R3TR" tm:type="PROG" tm:name="ZAPP"/></tm:task></tm:request></tm:root>',
        );
      case "repository/informationsystem/search":
        return res.end(
          '<adtcore:objectReferences><adtcore:objectReference adtcore:name="ZAPP" adtcore:packageName="' +
            pkg +
            '" adtcore:type="PROG/P" adtcore:uri="/sap/bc/adt/programs/programs/zapp"/></adtcore:objectReferences>',
        );
      case "programs/programs/zapp":
        return res.end('<program:program adtcore:name="ZAPP" adtcore:changedAt="2026-12-21T14:12:00Z"/>');
      case "programs/programs/zapp/source/main":
        res.setHeader("Content-Type", "text/plain");
        return res.end("REPORT zapp. WRITE 2.");
      case "atc/worklists":
        res.setHeader("Content-Type", "text/plain");
        return res.end("CHECK01");
      case "atc/runs":
        return res.end(
          "<worklistRun><worklistId>RUN01</worklistId><worklistTimestamp>2026-01-01T00:00:00Z</worklistTimestamp></worklistRun>",
        );
      case "atc/worklists/RUN01":
        return res.end(
          '<worklist id="RUN01" timestamp="2026-01-01T00:00:00Z" usedObjectSet="ALL" objectSetIsComplete="true"><objects/></worklist>',
        );
      case "abapunit/testruns":
        if (!body.includes('dangerous="false" critical="false"')) {
          res.statusCode = 400;
          return res.end();
        }
        return res.end(
          '<aunit:runResult><program><testClasses><testClass><testMethods><testMethod adtcore:name="CHECK"/></testMethods></testClass></testClasses></program></aunit:runResult>',
        );
      case "cts/transports":
        res.setHeader("Content-Type", "text/plain");
        return res.end("/D01K900003");
      case "cts/transportrequests/" + id + "/newreleasejobs":
        return res.end(
          '<tm:root><tm:releasereports><chkrun:checkReport chkrun:status="released"/></tm:releasereports></tm:root>',
        );
      default:
        res.statusCode = 404;
        return res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No server");
    const client = new ADTClient("http://127.0.0.1:" + address.port, "fixture", "local-only", "100", "EN", {
      timeout: 3000,
    });
    const change = await readChange(client, settings, id);
    expect(change.sources).toEqual({ "PROG:ZAPP": "REPORT zapp. WRITE 2." });
    expect(change.changedAt).toBe("2026-12-21T14:12:00.000Z");
    expect(change.tasks[0]?.released).toBe(true);
    expect(await runChecks(client, change.sources, "DEFAULT")).toEqual({
      atc: 0,
      critical: 0,
      tests: 1,
      alerts: 0,
    });
    const create = ["create", "PROG:ZAPP", "Approved fixture"],
      release = ["release", id];
    for (const args of [create, release])
      await expect(mutate(client, settings, args, async () => "yes")).rejects.toThrow("declined");
    expect(calls.filter((p) => p.endsWith("newreleasejobs") || p === "cts/transports")).toHaveLength(0);
    expect(await mutate(client, settings, create, async (p) => p)).toBe("D01K900003");
    expect(await mutate(client, settings, release, async (p) => p)).toBe(id);
    pkg = "ZOTHER";
    await expect(readChange(client, settings, id)).rejects.toThrow("outside approved package");
    await expect(mutate(client, settings, release, async (p) => p)).rejects.toThrow(
      "outside approved package",
    );
    expect(calls.filter((p) => p.endsWith("newreleasejobs"))).toHaveLength(1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 30000);

it("beats before each SAP call, reports the second read's time and stops when the API is gone", async () => {
  let now = Date.UTC(2026, 11, 21, 12);
  vi.useFakeTimers({ toFake: ["Date"], now });
  const names = ["ZONE", "ZTWO", "ZTHREE"];
  let calls = 0;
  // Every SAP call takes 20 seconds.
  const slow =
    <T>(answer: (...args: string[]) => T) =>
    async (...args: string[]) => {
      calls++;
      now += 20_000;
      vi.setSystemTime(now);
      return answer(...args);
    };
  const nameOf = (url: string) => (url.split("/").at(-1) as string).toUpperCase();
  const reader = {
    transportDetails: slow((n) => ({
      "tm:number": n,
      "tm:owner": "TEST",
      "tm:status": "D",
      tasks: [],
      objects: names.map((name) => ({ "tm:pgmid": "R3TR", "tm:type": "PROG", "tm:name": name })),
    })),
    searchObject: slow((name) => [
      {
        "adtcore:name": name,
        "adtcore:uri": "/sap/bc/adt/programs/programs/" + name.toLowerCase(),
        "adtcore:packageName": "ZTEAM",
      },
    ]),
    objectStructure: slow((url) => ({ metaData: { "adtcore:name": nameOf(url), "adtcore:changedAt": 1 } })),
    getObjectSource: slow(() => "REPORT z."),
    atcCheckVariant: slow(() => "CHECK"),
    createAtcRun: slow(() => ({ id: "RUN", infos: [] })),
    atcWorklists: slow(() => ({ id: "RUN", objectSetIsComplete: true, objects: [] })),
    unitTestRun: slow(() => []),
  } as unknown as Reader;
  const snapshot = { capturedAt: new Date(now).toISOString(), components: {}, objects: {} };
  const watch = { ...settings, qa: snapshot, prod: snapshot, variant: "DEFAULT" };
  try {
    let last = now;
    let longest = 0;
    const beat = async () => {
      longest = Math.max(longest, now - last);
      last = now;
    };
    const sent: Report[] = [];
    await poll(reader, watch, new Map(), async (r) => void sent.push(r), beat);
    expect(calls).toBeGreaterThan(20);
    // The API closes a session that is quiet for 90 seconds and refuses observations over 5 minutes old.
    expect(longest).toBeLessThan(90_000);
    expect(sent).toHaveLength(1);
    expect(now - Date.parse(sent[0]?.observedAt ?? "")).toBeLessThan(5 * 60_000);
    calls = 0;
    let beats = 0;
    const lost = async () => {
      if (++beats > 5) throw Error("Disconnected");
    };
    await expect(poll(reader, watch, new Map(), async () => {}, lost)).rejects.toThrow();
    expect(calls).toBeLessThan(6);
  } finally {
    vi.useRealTimers();
  }
});
it("has a route in the Helm chart", () => {
  const chart = new URL("../../../infra/helm/triage/templates/ingress.yaml", import.meta.url);
  expect(readFileSync(chart, "utf8")).toMatch(
    /path: \/bridge\/connect\s+pathType: Exact\s+backend: \{ service: \{ name: triage-api,/,
  );
});
