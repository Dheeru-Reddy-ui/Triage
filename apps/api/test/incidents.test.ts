import { demoLandscape } from "@triage/evals/demo";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { type Harness, harness, type Session } from "./helpers";

let h: Harness;
let admin: Session;
let second: Session;
let reader: string;
let changeReader: string;
const hour = Date.UTC(2026, 11, 20, 17);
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
  const L = demoLandscape();
  h = await harness(
    { reviews: { landscape: () => L } },
    { platform: { env: { ML_URL: "http://localhost:18042" }, now: () => new Date(hour + 60000) } },
  );
  admin = await h.t.signUp("response@acme.test");
  const org = await h.t.createOrg(admin, "Incident team");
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
