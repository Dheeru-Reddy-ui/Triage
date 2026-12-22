import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { landscapeSource } from "@triage/ingest";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { consumeReview, drainWorkspace } from "../src/queue";
import { harness } from "./helpers";

vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));

it("atomically queues validated transports, isolates jobs and persists only once", async () => {
  const sample = demoLandscape();
  const reviews = { landscape: () => sample };
  const h = await harness({ reviews });
  try {
    const user = await h.t.signUp("queue@acme.test");
    const ws = await h.t.createOrg(user, "Acme");
    const other = await h.t.createOrg(user, "Other");
    const as = await h.token(ws.workspaceId, user.userId, ["reviews:write", "reviews:read"]);
    const read = await h.token(other.workspaceId, user.userId, ["reviews:read"]);
    const path = "/v1/reviews/queue";
    const item = { change: "K4DK900231", target: "K4P" };
    const body = [item];
    expect((await h.req("POST", path, { as: read, body })).status).toBe(403);
    expect((await h.req("POST", path, { as, body: Array(101).fill(item) })).status).toBe(400);
    expect((await h.req("POST", path, { as, body: [item, { ...item, target: "missing" }] })).status).toBe(
      404,
    );
    expect(
      (await h.req("POST", path, { as: user, body, headers: { "sec-fetch-site": "same-site" } })).status,
    ).toBe(403);
    const accepted = await h.req("POST", path, { as, body });
    expect(accepted.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(accepted.status).toBe(202);
    const { ids } = (await accepted.json()) as { ids: string[] };
    const job = path + "/" + ids[0];
    expect((await h.req("GET", job, { as: read })).status).toBe(404);
    expect(await (await h.req("GET", job, { as })).json()).toMatchObject({ status: "queued" });
    const land = landscapeSource(reviews);
    expect(await consumeReview(h.t.db, land, ws.workspaceId)).toBe(true);
    expect(await consumeReview(h.t.db, land, ws.workspaceId)).toBe(false);
    expect(await (await h.req("GET", job, { as })).json()).toMatchObject({
      status: "done",
      reviewId: expect.any(String),
    });
    const again = await h.req("POST", path, { as, body });
    const failed = ((await again.json()) as { ids: string[] }).ids[0] as string;
    const unavailable = {
      ...land,
      prepare: async () => {
        throw Error("unavailable");
      },
    };
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(await consumeReview(h.t.db, unavailable, ws.workspaceId)).toBe(true);
      expect(await consumeReview(h.t.db, unavailable, ws.workspaceId)).toBe(false);
      await withWorkspace(h.t.db, ws.workspaceId, (tx) =>
        tx
          .update(schema.reviewJobs)
          .set({ availableAt: new Date(0) })
          .where(eq(schema.reviewJobs.id, failed)),
      );
    }
    expect(await consumeReview(h.t.db, land, ws.workspaceId)).toBe(false);
    expect(await (await h.req("GET", path + "/" + failed, { as })).json()).toMatchObject({
      status: "failed",
      reviewId: null,
    });
  } finally {
    await h.t.close();
  }
}, 90000);

it("sends webhooks for queued reviews in the same pass, and logs who changes a webhook", async () => {
  const sample = demoLandscape();
  const reviews = { landscape: () => sample };
  const starts: string[] = [];
  const workflows = {
    start: async (ref: { id: string }) => starts.push(ref.id) > 0,
    signal: async () => {},
  };
  const h = await harness({ reviews }, { platform: { workflows } });
  try {
    const user = await h.t.signUp("hooks@acme.test");
    const { workspaceId } = await h.t.createOrg(user, "Hooks");
    const made = await h.req("POST", "/v1/webhooks", {
      as: user,
      body: { url: "https://hooks.example.com/services/private-path" },
    });
    expect(made.ok).toBe(true);
    const { id } = (await made.json()) as { id: string };
    const body = [{ change: "K4DK900231", target: "K4P" }];
    expect((await h.req("POST", "/v1/reviews/queue", { as: user, body })).status).toBe(202);
    const land = landscapeSource(reviews);
    expect(await drainWorkspace(h.t.db, land, workspaceId, workflows)).toEqual([]);
    expect(starts).toHaveLength(1);
    // An engine outage is reported and the delivery stays queued for the next pass.
    const down = { ...workflows, start: async () => Promise.reject(new Error("down")) };
    expect((await h.req("POST", "/v1/reviews/queue", { as: user, body })).status).toBe(202);
    expect(await drainWorkspace(h.t.db, land, workspaceId, down)).toEqual(["webhooks"]);
    await drainWorkspace(h.t.db, land, workspaceId, workflows);
    expect(new Set(starts).size).toBe(2);
    const replay = "/v1/webhooks/deliveries/" + starts[0] + "/replay";
    expect((await h.req("POST", replay, { as: user })).status).toBe(200);
    expect((await h.req("DELETE", "/v1/webhooks/" + id, { as: user })).ok).toBe(true);
    const events = await withWorkspace(h.t.db, workspaceId, (tx) => tx.select().from(schema.auditEvents));
    const hooks = events.filter((e) => e.action.startsWith("webhook."));
    expect(hooks.map((e) => e.action).sort()).toEqual([
      "webhook.created",
      "webhook.disabled",
      "webhook.replayed",
    ]);
    expect(JSON.stringify(hooks)).not.toContain("private-path");
  } finally {
    await h.t.close();
  }
}, 90000);
