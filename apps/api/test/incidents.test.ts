import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { type Harness, harness, type Session } from "./helpers";

let h: Harness;
let admin: Session;
let second: Session;
let reader: string;
let changeReader: string;
let ws: string;
let clock: number;
const hour = Date.UTC(2026, 11, 20, 17);
const MINUTE = 60_000;
const counts = [...Array(168).fill(2), 40];
const input = {
  system: "K4P",
  program: "ZR_SD_PRICING",
  kind: "ST22",
  code: "OVERFLOW",
  line: 14,
  start: new Date(hour - 168 * 3600000).toISOString(),
  counts,
};
beforeAll(async () => {
  clock = hour + MINUTE;
  const L = demoLandscape();
  h = await harness(
    { reviews: { landscape: () => L } },
    { platform: { env: { ML_URL: "http://localhost:18042" }, now: () => new Date(clock) } },
  );
  admin = await h.t.signUp("response@acme.test");
  const org = await h.t.createOrg(admin, "Incident team");
  ws = org.workspaceId;
  second = await h.t.signUp("other@acme.test");
  await h.t.createOrg(second, "Second team");
  reader = await h.token(org.workspaceId, admin.userId, ["releases:read"]);
  changeReader = await h.token(org.workspaceId, admin.userId, ["changes:read"]);
}, 60000);
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => h?.t.close());
it("isolates the feed, refuses conflicting uploads and deduplicates retries", async () => {
  const peak = { offset: 168, peak: 168, observed: 40, expected: 2, before: 2, after: 40, z: 38 };
  const post = (body: unknown) => h.req("POST", "/v1/signals", { as: admin, body });
  expect((await h.req("POST", "/v1/signals", { as: reader, body: input })).status).toBe(403);
  expect((await post({ ...input, counts: [1] })).status).toBe(400);
  vi.stubGlobal("fetch", async () => Response.json({ anomaly: true, peak, windows: [peak] }));
  const created = await post(input);
  expect(created.status).toBe(200);
  const a = (await created.json()) as { incidentId: string };
  expect(a.incidentId).toBeTruthy();
  expect(await (await post(input)).json()).toMatchObject(a);
  const another = await post({ ...input, code: "OTHER" });
  expect(another.status).toBe(200);
  expect(await another.json()).not.toMatchObject({ incidentId: a.incidentId });
  expect((await post({ ...input, counts: [3, ...counts.slice(1)] })).status).toBe(409);
  const found = async (search: string) =>
    (
      (await (await h.req("GET", "/v1/incidents?search=" + search, { as: admin })).json()) as {
        items: unknown[];
      }
    ).items.length;
  expect(await found("ZR_SD_PRICING")).toBe(2);
  // An underscore is a letter here, not a wildcard.
  expect(await found("ZR_SD_PRICIN_")).toBe(0);
  expect(await found("%25")).toBe(0);
  const path = "/v1/incidents/" + a.incidentId + "/root-cause";
  expect((await h.req("GET", path, { as: second })).status).toBe(404);
  expect(await (await h.req("GET", path, { as: reader })).json()).toMatchObject({
    rollback: null,
    candidates: [],
    canRollback: false,
  });
  expect(await (await h.req("GET", "/v1/incidents", { as: second })).json()).toMatchObject({ items: [] });
  vi.stubGlobal("fetch", async () =>
    Response.json({
      p: 0.2,
      lower: 0,
      upper: 1,
      drivers: [],
      metrics: { auc: 0.8, ece: 0.02, coverage: 0.9 },
      version: "test",
    }),
  );
  const url = "/v1/changes/K4DK900231/risk?target=K4P";
  expect(await (await h.req("GET", url, { as: admin })).json()).toMatchObject({
    similar: expect.arrayContaining([expect.objectContaining({ id: a.incidentId })]),
  });
  for (const as of [changeReader, second]) {
    expect(await (await h.req("GET", url, { as })).json()).toMatchObject({ similar: [] });
  }
});
it("refuses missing and invalid model results", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ p: 2 }));
  expect((await h.req("GET", "/v1/changes/K4DK900224/risk?target=K4P", { as: admin })).status).toBe(503);
  expect((await h.req("POST", "/v1/signals", { as: admin, body: input })).status).toBe(503);
});

it("rejects an impossible deployment window before committing evidence", async () => {
  const peak = { offset: 166, peak: 168, observed: 40, expected: 2, before: 2, after: 40, z: 38 };
  vi.stubGlobal("fetch", async () => Response.json({ anomaly: true, peak, windows: [peak] }));
  expect((await h.req("POST", "/v1/signals", { as: admin, body: input })).status).toBe(503);
});

/** Answers like the ML service: the last bucket is the peak, and a spike from 8 events. */
const lastBucket = async (_url: unknown, init?: RequestInit) => {
  const { counts: all, values = all } = JSON.parse(String(init?.body)) as Record<string, number[]>;
  const list = values as number[];
  const observed = list.at(-1) as number;
  const at = list.length - 1;
  const anomaly = observed >= 8;
  const peak = {
    offset: at,
    peak: at,
    observed,
    expected: 2,
    before: 2,
    after: observed,
    z: anomaly ? 9 : 0,
  };
  return Response.json({ anomaly, peak, windows: [peak] });
};
it("lets the running hour grow until it ends, then keeps it as it is", async () => {
  vi.stubGlobal("fetch", lastBucket);
  const quiet = Array(167).fill(2) as number[];
  const send = (from: number, list: number[], line?: number) =>
    h.req("POST", "/v1/signals", {
      as: admin,
      body: {
        ...input,
        program: "ZR_HOURLY",
        start: new Date(from).toISOString(),
        counts: list,
        ...(line ? { line } : { line: undefined }),
      },
    });
  const start = hour - 167 * 60 * MINUTE;
  clock = hour + 5 * MINUTE;
  expect((await send(start, [...quiet, 3])).status).toBe(200);
  // The spike arrives later in the same hour, with the line it dumps on.
  clock = hour + 40 * MINUTE;
  const spike = await send(start, [...quiet, 12], 14);
  expect(spike.status).toBe(200);
  expect(((await spike.json()) as { incidentId: string }).incidentId).toBeTruthy();
  expect((await send(start, [...quiet, 4])).status).toBe(409);
  // The next hour's window carries the final count, and the running hour again starts small.
  clock = hour + 65 * MINUTE;
  const next = [...quiet.slice(1), 15, 1];
  expect((await send(start + 60 * MINUTE, next)).status).toBe(200);
  expect((await send(start + 60 * MINUTE, next)).status).toBe(200);
  expect((await send(start + 60 * MINUTE, [...quiet.slice(1), 16, 1])).status).toBe(409);
  await expect(
    withWorkspace(h.t.db, ws, (tx) =>
      tx
        .update(schema.signals)
        .set({ count: 99 })
        .where(eq(schema.signals.hour, new Date(hour))),
    ),
  ).rejects.toThrow();
  clock = hour + MINUTE;
});

it("frees a request key after an outage or a stopped server, but not while a request runs", async () => {
  const body = { ...input, program: "ZR_KEYS" };
  const send = () =>
    h.req("POST", "/v1/signals", { as: admin, body, headers: { "idempotency-key": "signals-1" } });
  vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
  expect((await send()).status).toBe(503);
  vi.stubGlobal("fetch", lastBucket);
  expect((await send()).status).toBe(200);
  expect((await send()).headers.get("idempotency-replayed")).toBe("true");
  const reopen = (createdAt: Date) =>
    withWorkspace(h.t.db, ws, (tx) => tx.update(schema.apiKeysUsed).set({ response: null, createdAt }));
  await reopen(new Date());
  expect((await send()).status).toBe(409);
  await reopen(new Date(Date.now() - 16 * MINUTE));
  expect((await send()).status).toBe(200);
});
