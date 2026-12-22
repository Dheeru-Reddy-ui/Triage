import { randomBytes } from "node:crypto";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { auditVaultFrom } from "@triage/services";
import { expect, it, vi } from "vitest";
import { harness } from "./helpers";

it("limits evidence to readers in the owning workspace and emits only aggregate metrics", async () => {
  const vault = await auditVaultFrom({ seed: randomBytes(32).toString("base64") });
  const landscape = demoLandscape();
  const h = await harness({
    audit: { vault },
    reviews: { landscape: () => landscape, offlineReason: "Local test" },
  });
  try {
    const user = await h.t.signUp("owner@acme.test");
    const org = await h.t.createOrg(user, "Acme");
    const other = await h.t.signUp("another@tenant.test");
    await h.t.createOrg(other, "Other");
    const limited = await h.token(org.workspaceId, user.userId, ["changes:read"]);
    const res = await h.req("POST", "/v1/reviews", {
      as: user,
      body: { change: "K4DK900231", target: "K4P" },
    });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const path = "/v1/reviews/" + id + "/evidence";
    expect((await h.req("GET", path)).status).toBe(401);
    expect((await h.req("GET", path, { as: limited })).status).toBe(403);
    expect((await h.req("GET", path, { as: other })).status).toBe(404);
    expect((await h.req("GET", path, { as: user })).status).toBe(200);
    expect((await h.req("GET", "/readyz")).status).toBe(200);
    const run = (id: string, type: string, age: number) => ({
      id,
      type,
      workspaceId: org.workspaceId,
      status: "failed",
      createdAt: new Date(Date.now() - age),
      updatedAt: new Date(Date.now() - age),
    });
    const add = (...rows: ReturnType<typeof run>[]) =>
      withWorkspace(h.t.db, org.workspaceId, (tx) => tx.insert(schema.workflowRuns).values(rows));
    // A dead webhook endpoint and a failure from two hours ago don't keep the alert firing.
    await add(run("hook", "webhook", 0), run("old", "release", 2 * 3_600_000));
    const metrics = await (await h.req("GET", "/metrics")).text();
    expect(metrics).toMatch(/triage_requests_total [1-9]/);
    expect(metrics).toContain("triage_failed_workflows 0");
    await add(run("new", "release", 60_000));
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31_000 });
    expect(await (await h.req("GET", "/metrics")).text()).toContain("triage_failed_workflows 1");
    vi.useRealTimers();
    expect(metrics).not.toContain(org.workspaceId);
    expect(metrics).not.toContain(id);
    expect(metrics).not.toContain("acme.test");
  } finally {
    vi.useRealTimers();
    await h.t.close();
  }
}, 90000);
