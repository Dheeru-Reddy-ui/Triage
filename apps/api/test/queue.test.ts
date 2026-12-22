import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { landscapeSource } from "@triage/ingest";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { consumeReview } from "../src/queue";
import { harness } from "./helpers";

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
