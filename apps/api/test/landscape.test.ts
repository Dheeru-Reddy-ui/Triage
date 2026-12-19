import { demoLandscape } from "@triage/evals/demo";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, harness, type Session } from "./helpers";

/** The screens' read side (P7): landscape, changes, one change, dashboard, release preview, events. */

const landscape = demoLandscape();

// Loading a system's code: K4Q's waits until the blast-radius test opens this gate, as a freshly
// started server's would while it parses the replayed history.
let openK4Q: () => void = () => {};
const k4qLoaded = new Promise<void>((resolve) => {
  openK4Q = resolve;
});

/** Reads server-sent events from a streaming response until `done` says stop. */
async function readEvents(
  res: Response,
  done: (events: Array<{ event: string; data: Record<string, unknown> }>) => boolean,
  ms = 5000,
): Promise<Array<{ event: string; data: Record<string, unknown> }>> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error("no body");
  const decoder = new TextDecoder();
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  let buf = "";
  const deadline = Date.now() + ms;
  while (!done(events)) {
    if (Date.now() > deadline) throw new Error(`timed out after ${events.map((e) => e.event).join(", ")}`);
    const { value, done: end } = await reader.read();
    if (end) break;
    buf += decoder.decode(value, { stream: true });
    let cut = buf.indexOf("\n\n");
    while (cut >= 0) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      const lines = block.split("\n");
      const event = lines
        .find((l) => l.startsWith("event:"))
        ?.slice(6)
        .trim();
      const data = lines
        .find((l) => l.startsWith("data:"))
        ?.slice(5)
        .trim();
      if (event && data) events.push({ event, data: JSON.parse(data) as Record<string, unknown> });
      cut = buf.indexOf("\n\n");
    }
  }
  await reader.cancel();
  return events;
}

describe("the landscape the screens read", () => {
  let h: Harness;
  let priya: Session;
  let ws: { organizationId: string; workspaceId: string };

  beforeAll(async () => {
    h = await harness({
      reviews: {
        landscape: () => landscape,
        prepare: (sid) => (sid === "K4Q" ? k4qLoaded : Promise.resolve()),
        offlineReason: "no model provider is configured",
      },
    });
    priya = await h.t.signUp("priya@acme.test");
    ws = await h.t.createOrg(priya, "Acme SAP");
  }, 60_000);
  afterAll(async () => h?.t.close());

  it("shows systems on their route, what waits for each, and no drift", async () => {
    const res = await h.req("GET", "/v1/landscape", { as: priya });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      about: string;
      systems: Array<{ sid: string; waiting: number; imported: number }>;
      routes: Array<{ line: string; systems: string[] }>;
      drift: unknown[];
    };
    expect(body.about).toBe("the Kestrel Retail sample landscape");
    expect(body.routes).toEqual([{ line: "N", systems: ["K4D", "K4Q", "K4P"] }]);
    expect(body.systems.map((s) => [s.sid, s.waiting, s.imported])).toEqual([
      ["K4D", 0, 0],
      ["K4Q", 3, 0],
      ["K4P", 3, 0],
    ]);
    expect(body.drift).toEqual([]);
  });

  it("opens one change with its objects and its blast radius in production", async () => {
    const res = await h.req("GET", "/v1/changes/K4DK900231", { as: priya });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      target: string;
      objects: Array<{ key: string; v: number; package: string }>;
      blast: { roots: string[]; system: string; usageSynthetic: boolean } | null;
    };
    expect(body.target).toBe("K4P");
    expect(body.objects).toEqual([{ key: "PROG:ZR_SD_PRICING", v: 2, op: "modify", package: "ZKST_SD" }]);
    expect(body.blast).toMatchObject({ system: "K4P", roots: ["PROG:ZR_SD_PRICING"], usageSynthetic: true });
    expect((await h.req("GET", "/v1/changes/K4DK999999", { as: priya })).status).toBe(404);
    expect((await h.req("GET", "/v1/changes/K4DK900231?target=XYZ", { as: priya })).status).toBe(404);
  });

  it("answers a change while the target's code loads, and gives its blast radius once it has", async () => {
    type Detail = {
      target: string;
      blast: { system: string; roots: string[] } | null;
      blastPending?: boolean;
    };
    const read = async () =>
      (await (await h.req("GET", "/v1/changes/K4DK900231?target=K4Q", { as: priya })).json()) as Detail;
    expect(await read()).toMatchObject({ target: "K4Q", blast: null, blastPending: true });
    openK4Q();
    await new Promise((r) => setTimeout(r, 0));
    const loaded = await read();
    expect(loaded.blastPending).toBeUndefined();
    expect(loaded.blast).toMatchObject({ system: "K4Q", roots: ["PROG:ZR_SD_PRICING"] });
  });

  it("plans a release: the report pulls in the method it calls, and the simulation imports cleanly", async () => {
    const res = await h.req("GET", "/v1/release-preview?target=K4P&changes=K4DK900231", { as: priya });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      route: string[];
      changes: Array<{ id: string; requested: boolean }>;
      plan: { order: string[]; added: Array<{ transport: string; requiredBy: string }>; edges: unknown[] };
      simulation: { maxRc: number; systems: Array<{ system: string }> };
    };
    expect(body.route).toEqual(["K4Q", "K4P"]);
    expect(body.plan.order).toEqual(["K4DK900224", "K4DK900231"]);
    expect(body.plan.added).toMatchObject([{ transport: "K4DK900224", requiredBy: "K4DK900231" }]);
    expect(body.changes.map((c) => [c.id, c.requested])).toEqual([
      ["K4DK900224", false],
      ["K4DK900231", true],
    ]);
    expect(body.simulation.systems.map((s) => s.system)).toEqual(["K4Q", "K4P"]);
    expect(body.simulation.maxRc).toBe(0);
    const bad = await h.req("GET", "/v1/release-preview?changes=K4DK900231,NOPE", { as: priya });
    expect(bad.status).toBe(404);
    expect(await bad.json()).toMatchObject({ error: "unknown change NOPE" });
  });

  it("puts a blocked change first on the dashboard, with its findings in the heatmap", async () => {
    const review = await h.req("POST", "/v1/reviews", {
      as: priya,
      headers: { origin: "http://localhost:3040" },
      body: { change: "K4DK900231", target: "K4P" },
    });
    expect(review.status).toBe(200);
    const res = await h.req("GET", "/v1/dashboard", { as: priya });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      target: string;
      readiness: {
        waiting: number;
        passedPrevious: number;
        previous: string;
        reviewed: Record<string, number>;
        unreviewed: number;
        next: Array<{ id: string; latest?: { decision: string } }>;
      };
      delivery: { deployments: number; leadTimeHours: unknown };
      heatmap: { systems: string[]; cells: Array<{ system: string; check: string; findings: number }> };
      recent: Array<{ change: string; decision: string }>;
    };
    expect(body.target).toBe("K4P");
    expect(body.readiness).toMatchObject({
      waiting: 3,
      passedPrevious: 0,
      previous: "K4Q",
      reviewed: { PASS: 0, WARN: 0, BLOCK: 1 },
      unreviewed: 2,
    });
    expect(body.readiness.next[0]).toMatchObject({ id: "K4DK900231", latest: { decision: "BLOCK" } });
    expect(body.delivery).toMatchObject({ deployments: 0, leadTimeHours: null });
    expect(body.heatmap.systems).toEqual(["K4Q", "K4P"]);
    expect(body.heatmap.cells.some((c) => c.system === "K4P" && c.findings > 0)).toBe(true);
    expect(body.recent.map((r) => [r.change, r.decision])).toEqual([["K4DK900231", "BLOCK"]]);

    const list = (await (await h.req("GET", "/v1/changes", { as: priya })).json()) as {
      changes: Array<{ id: string; latest?: { decision: string } }>;
    };
    expect(list.changes.find((c) => c.id === "K4DK900231")?.latest?.decision).toBe("BLOCK");
    expect(list.changes.find((c) => c.id === "K4DK900224")?.latest).toBeUndefined();
  });

  it("needs changes:read", async () => {
    const reader = await h.token(ws.workspaceId, priya.userId, ["reviews:read"]);
    for (const path of ["/v1/dashboard", "/v1/landscape", "/v1/changes/K4DK900231", "/v1/events/stream"])
      expect((await h.req("GET", path, { as: reader })).status).toBe(403);
  });

  it("streams this workspace's events, and none of another's", async () => {
    const stream = await h.req("GET", "/v1/events/stream", { as: priya });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const other = await h.t.signUp("lena@other.test");
    await h.t.createOrg(other, "Other Co");
    const reading = readEvents(stream, (es) => es.some((e) => e.event === "review.completed"));
    // Another workspace's review first: it must not show up in Priya's stream.
    await h.req("POST", "/v1/reviews", {
      as: other,
      headers: { origin: "http://localhost:3040" },
      body: { change: "K4DK900240", target: "K4P" },
    });
    await h.req("POST", "/v1/reviews", {
      as: priya,
      headers: { origin: "http://localhost:3040" },
      body: { change: "K4DK900224", target: "K4P" },
    });
    const events = await reading;
    expect(events.map((e) => e.event)).toEqual(["ready", "review.completed"]);
    expect(events[1]?.data).toMatchObject({
      type: "review.completed",
      workspaceId: ws.workspaceId,
      data: { change: "K4DK900224", target: "K4P" },
    });
  });
});
