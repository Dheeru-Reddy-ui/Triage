/**
 * Releases end to end on a migrated database (plan P8): the release workflow on TRiage's engine, its
 * history in Postgres, its activities against the simulated landscape, and people deciding through
 * the service. The engine's clock is a test clock, so a night's wait for the 02:00 window takes no time.
 */
import { LandscapeIndex } from "@triage/core";
import { schema, verifyAudit, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { Engine, TestClock } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Actor,
  cancelRelease,
  createRelease,
  decide,
  getRelease,
  linkKey,
  listReleases,
  openApprovals,
  overrideStage,
  PgWorkflowStore,
  type ReleaseContext,
  readApprovalLink,
  releaseActivities,
  releaseEvidence,
  rollbackRelease,
  runOf,
  ServiceError,
  signLink,
} from "../src/index";
import { type TestPlatform, testPlatform } from "../src/testing";

const idx = new LandscapeIndex(demoLandscape());
// Thursday 17 December 2026, 15:00 in Berlin.
const T0 = Date.UTC(2026, 11, 17, 14, 0);
// The next nightly window in production: Friday 02:00 Berlin, 01:00 UTC.
const WINDOW = Date.UTC(2026, 11, 18, 1, 0);
const KEY = linkKey("test-only-auth-secret-0123456789abcdef");

interface World {
  t: TestPlatform;
  clock: TestClock;
  engine: Engine;
  c: ReleaseContext;
  ws: string;
  other: string;
  people: Record<"rm" | "qa" | "cab" | "dev", Actor>;
}

async function world(): Promise<World> {
  const t = await testPlatform();
  const s = await t.signUp("lena@acme.test", "Lena Brandt");
  const { workspaceId } = await t.createOrg(s, "Acme Retail");
  const s2 = await t.signUp("olu@globex.test", "Olu Ade");
  const { workspaceId: other } = await t.createOrg(s2, "Globex");
  const clock = new TestClock(T0);
  const engine = new Engine({
    store: new PgWorkflowStore(t.db),
    workflows: releaseWorkflows,
    activities: releaseActivities({
      db: t.db,
      landscape: () => idx,
      links: { key: KEY, webUrl: "http://localhost:3040" },
    }),
    clock,
    owner: "test-worker",
  });
  const c: ReleaseContext = {
    db: t.db,
    landscape: () => idx,
    workflows: {
      start: (r, type, input) => engine.start(r, type, input),
      signal: (r, n, p) => engine.signal(r, n, p),
      history: (r) => engine.history(r),
    },
    now: () => new Date(clock.now()),
  };
  const person = (id: string, name: string, role: string): Actor => ({ type: "user", id, name, role });
  return {
    t,
    clock,
    engine,
    c,
    ws: workspaceId,
    other,
    people: {
      rm: person(s.userId, "Lena Brandt", "release_manager"),
      qa: person("user-qa", "Priya Nair", "qa"),
      cab: person("user-cab", "Meera Iyer", "cab"),
      dev: person("user-dev", "Omar Haddad", "developer"),
    },
  };
}

const stageStatus = (r: Awaited<ReturnType<typeof getRelease>>) =>
  Object.fromEntries(r.stages.map((s) => [s.id, s.status]));

describe("a normal release", () => {
  let w: World;
  let id: string;
  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("runs its checks and deploys to QA, then waits for QA's sign-off", async () => {
    ({ id } = await createRelease(w.c, w.ws, w.people.rm, {
      name: "Campaign pricing",
      kind: "normal",
      items: [
        { kind: "transport", ref: "K4DK900231" },
        { kind: "transport", ref: "K4DK900224" },
        { kind: "transport", ref: "K4DK900240" },
      ],
      via: "ui",
    }));
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(stageStatus(r)).toMatchObject({
      validate: "passed",
      review: "passed",
      plan: "passed",
      "simulate-K4Q": "passed",
      "deploy-K4Q": "passed",
      "verify-K4Q": "passed",
      "approve-qa": "waiting",
      "approve-cab": "pending",
      "deploy-K4P": "pending",
    });
    // Reviewed in the planned order: the hero change after the method it calls.
    const review = r.stages.find((s) => s.id === "review")?.detail as {
      reviews: Array<{ transport: string; decision: string; after?: string[] }>;
    };
    expect(review.reviews.find((x) => x.transport === "K4DK900231")).toMatchObject({
      decision: "PASS",
      after: ["K4DK900224"],
    });
    // Imported into QA in the planner's order, each under its idempotency key.
    expect(r.deployments.map((d) => `${d.system}:${d.ref}:${d.status}`)).toEqual([
      "K4Q:K4DK900224:deployed",
      "K4Q:K4DK900231:deployed",
      "K4Q:K4DK900240:deployed",
    ]);
    expect(r.stages.find((s) => s.id === "approve-qa")?.request).toMatchObject({
      role: "qa",
      status: "open",
    });
    expect(r.notifications.some((n) => n.channel === "inapp" && n.recipient === "role:qa")).toBe(true);
    expect(await openApprovals(w.t.db, w.ws, w.people.qa)).toEqual([
      expect.objectContaining({ releaseId: id, stageId: "approve-qa" }),
    ]);
    expect(await openApprovals(w.t.db, w.ws, w.people.cab)).toEqual([]);
  });

  it("refuses a decision from the wrong role or on a manifest the approver didn't see", async () => {
    const r = await getRelease(w.t.db, w.ws, id);
    const hash = r.manifestHash ?? "";
    await expect(
      decide(w.c, w.ws, w.people.dev, id, {
        stageId: "approve-qa",
        decision: "approve",
        manifestHash: hash,
        via: "ui",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      decide(w.c, w.ws, w.people.cab, id, {
        stageId: "approve-qa",
        decision: "approve",
        manifestHash: hash,
        via: "ui",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      decide(w.c, w.ws, w.people.qa, id, {
        stageId: "approve-qa",
        decision: "approve",
        manifestHash: "0".repeat(64),
        via: "ui",
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      decide(w.c, w.ws, w.people.qa, id, {
        stageId: "approve-cab",
        decision: "approve",
        manifestHash: hash,
        via: "ui",
      }),
    ).rejects.toBeInstanceOf(ServiceError);
    // Another workspace doesn't see the release at all.
    await expect(getRelease(w.t.db, w.other, id)).rejects.toMatchObject({ status: 404 });
  });

  it("goes through both approvals and waits for production's 02:00 window", async () => {
    const hash = (await getRelease(w.t.db, w.ws, id)).manifestHash ?? "";
    await decide(w.c, w.ws, w.people.qa, id, {
      stageId: "approve-qa",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
      comment: "Regression pack green",
    });
    await w.engine.runUntilIdle();
    expect(stageStatus(await getRelease(w.t.db, w.ws, id))).toMatchObject({
      "approve-qa": "passed",
      "approve-cab": "waiting",
    });
    await decide(w.c, w.ws, w.people.cab, id, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash: hash,
      via: "slack",
    });
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(stageStatus(r)).toMatchObject({
      "approve-cab": "passed",
      "simulate-K4P": "passed",
      "window-K4P": "waiting",
      "deploy-K4P": "pending",
    });
    expect(r.stages.find((s) => s.id === "window-K4P")?.detail).toMatchObject({ opensAt: WINDOW });
    expect(r.approvals.map((a) => `${a.stageId}:${a.decision}:${a.actor}:${a.via}:${a.counted}`)).toEqual([
      "approve-qa:approve:Priya Nair:ui:true",
      "approve-cab:approve:Meera Iyer:slack:true",
    ]);
  });

  it("imports into production at 02:00 Berlin time once the clock gets there", async () => {
    // An hour before the window nothing moves.
    w.clock.set(WINDOW - 3_600_000);
    await w.engine.runUntilIdle();
    expect(stageStatus(await getRelease(w.t.db, w.ws, id))["deploy-K4P"]).toBe("pending");
    w.clock.set(WINDOW);
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("done");
    expect(stageStatus(r)).toMatchObject({
      "window-K4P": "passed",
      "deploy-K4P": "passed",
      "verify-K4P": "passed",
    });
    const prd = r.deployments.filter((d) => d.system === "K4P");
    expect(prd.map((d) => d.ref)).toEqual(["K4DK900224", "K4DK900231", "K4DK900240"]);
    for (const d of prd) expect(d.at).toBe(new Date(WINDOW).toISOString());
    const keys = await withWorkspace(w.t.db, w.ws, (tx) =>
      tx
        .select({ key: schema.deployments.idempotencyKey })
        .from(schema.deployments)
        .where(eq(schema.deployments.system, "K4P")),
    );
    expect(keys.map((k) => k.key).sort()).toEqual(r.items.map((i) => `${id}:K4P:${i.id}`).sort());
    const run = await w.engine.get(runOf(w.ws, id));
    expect(run).toMatchObject({ status: "completed", result: { status: "done" } });
  });

  it("keeps evidence: the manifest, who approved what, the deploys, the workflow's history", async () => {
    const e = await releaseEvidence(w.c, w.ws, id);
    expect(e.manifestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(e.manifest).toMatchObject({
      release: id,
      items: expect.arrayContaining([expect.objectContaining({ ref: "K4DK900231" })]),
    });
    expect(e.approvals).toHaveLength(2);
    expect(e.deployments).toHaveLength(6);
    expect(e.workflow.events).toBeGreaterThan(20);
    const audit = await withWorkspace(w.t.db, w.ws, (tx) => verifyAudit(tx, w.ws));
    expect(audit.ok).toBe(true);
    const actions = await withWorkspace(w.t.db, w.ws, (tx) =>
      tx.select({ action: schema.auditEvents.action }).from(schema.auditEvents),
    );
    expect(actions.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "release.created",
        "release.submitted",
        "release.approved",
        "release.deployed",
        "release.done",
      ]),
    );
    expect((await listReleases(w.t.db, w.ws))[0]).toMatchObject({
      id,
      status: "done",
      items: 3,
      current: null,
    });
  });

  it("rolls the finished release back on request, newest deploy first", async () => {
    await expect(rollbackRelease(w.c, w.ws, w.people.rm, id, "short")).rejects.toMatchObject({ status: 400 });
    expect(
      await rollbackRelease(w.c, w.ws, w.people.rm, id, "Pricing errors reported by stores after go-live"),
    ).toEqual({ via: "workflow" });
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("rolled_back");
    expect(r.deployments.every((d) => d.status === "rolled_back")).toBe(true);
    expect(r.rollbacks).toHaveLength(6);
    await expect(
      rollbackRelease(w.c, w.ws, w.people.rm, id, "Pricing errors reported by stores after go-live"),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe("blocks, overrides and failures", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("blocks the hero change shipped alone, until a release manager overrides with a reason", async () => {
    const { id } = await createRelease(w.c, w.ws, w.people.rm, {
      name: "Hero alone",
      kind: "normal",
      items: [{ kind: "transport", ref: "K4DK900231" }],
      via: "api",
    });
    await w.engine.runUntilIdle();
    let r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("blocked");
    expect(stageStatus(r).review).toBe("blocked");
    const detail = r.stages.find((s) => s.id === "review")?.detail as { blocking: string[] };
    expect(detail.blocking).toEqual(["K4DK900231"]);
    // A review of its own was stored, by the release.
    const reviews = await withWorkspace(w.t.db, w.ws, (tx) =>
      tx.select({ via: schema.reviews.via, decision: schema.reviews.decision }).from(schema.reviews),
    );
    expect(reviews).toEqual([{ via: "release", decision: "BLOCK" }]);
    await expect(
      overrideStage(w.c, w.ws, w.people.rm, id, { stageId: "review", justification: "ok" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      overrideStage(w.c, w.ws, w.people.rm, id, {
        stageId: "plan",
        justification: "the plan isn't blocked yet",
      }),
    ).rejects.toMatchObject({ status: 409 });
    await overrideStage(w.c, w.ws, w.people.rm, id, {
      stageId: "review",
      justification: "Accepting the risk: the method ships next week",
    });
    await w.engine.runUntilIdle();
    r = await getRelease(w.t.db, w.ws, id);
    // The planner then says K4DK900224 has to ship too.
    expect(stageStatus(r)).toMatchObject({ review: "overridden", plan: "blocked" });
    expect(JSON.stringify(r.stages.find((s) => s.id === "plan")?.detail)).toContain(
      "K4DK900224 has to ship too",
    );
    await cancelRelease(w.c, w.ws, w.people.rm, id, "Re-planning with the method's transport");
    await w.engine.runUntilIdle();
    r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("cancelled");
    expect(r.overrides).toEqual([
      expect.objectContaining({ stageId: "review", kind: "block", actor: "Lena Brandt" }),
    ]);
    expect(r.deployments).toEqual([]);
  });

  it("rolls back what it deployed when a deploy fails", async () => {
    const { id } = await createRelease(w.c, w.ws, w.people.rm, {
      name: "Portal and orders",
      kind: "urgent",
      items: [
        { kind: "cpi_package", ref: "com.kestrel.orders", version: "1.4.2" },
        { kind: "mta_archive", ref: "kestrel-portal", version: "2.4.0-beta" },
      ],
      via: "ui",
    });
    await w.engine.runUntilIdle();
    let r = await getRelease(w.t.db, w.ws, id);
    // The simulation already sees the failing deploy.
    expect(stageStatus(r)["simulate-K4P"]).toBe("blocked");
    await overrideStage(w.c, w.ws, w.people.rm, id, {
      stageId: "simulate-K4P",
      justification: "The binding is being created by BTP ops right now",
    });
    await w.engine.runUntilIdle();
    const hash = (await getRelease(w.t.db, w.ws, id)).manifestHash ?? "";
    await decide(w.c, w.ws, w.people.cab, id, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
    });
    await w.engine.runUntilIdle();
    r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("rolled_back");
    expect(stageStatus(r)["deploy-K4P"]).toBe("rolled_back");
    expect(r.deployments.map((d) => `${d.ref}:${d.status}`)).toEqual([
      "com.kestrel.orders:rolled_back",
      "kestrel-portal:failed",
    ]);
    expect(r.rollbacks).toHaveLength(1);
  });

  it("rolls back when the checks after a deploy fail", async () => {
    const { id } = await createRelease(w.c, w.ws, w.people.rm, {
      name: "Orders 1.5",
      kind: "urgent",
      items: [{ kind: "cpi_package", ref: "com.kestrel.orders", version: "1.5.0" }],
      via: "ui",
    });
    await w.engine.runUntilIdle();
    const hash = (await getRelease(w.t.db, w.ws, id)).manifestHash ?? "";
    await decide(w.c, w.ws, w.people.cab, id, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
    });
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("rolled_back");
    expect(stageStatus(r)["verify-K4P"]).toBe("rolled_back");
    expect(JSON.stringify(r.stages.find((s) => s.id === "verify-K4P")?.detail)).toContain(
      "OData service answers 500",
    );
  });

  it("stops on a CAB rejection without deploying to production", async () => {
    const { id } = await createRelease(w.c, w.ws, w.people.rm, {
      name: "Pricing sync",
      kind: "urgent",
      items: [{ kind: "cpi_package", ref: "com.kestrel.pricing", version: "2.1.0" }],
      via: "ui",
    });
    await w.engine.runUntilIdle();
    const hash = (await getRelease(w.t.db, w.ws, id)).manifestHash ?? "";
    await decide(w.c, w.ws, w.people.cab, id, {
      stageId: "approve-cab",
      decision: "reject",
      manifestHash: hash,
      via: "ui",
      comment: "Not during the sale",
    });
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("rejected");
    expect(r.deployments).toEqual([]);
  });

  it("refuses unknown items and impossible stage lists up front", async () => {
    await expect(
      createRelease(w.c, w.ws, w.people.rm, {
        name: "x",
        kind: "normal",
        items: [{ kind: "transport", ref: "K4DK999999" }],
        via: "api",
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      createRelease(w.c, w.ws, w.people.rm, {
        name: "x",
        kind: "normal",
        items: [{ kind: "mta_archive", ref: "kestrel-portal", version: "9.9.9" }],
        via: "api",
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      createRelease(w.c, w.ws, w.people.rm, { name: "x", kind: "normal", items: [], via: "api" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      createRelease(w.c, w.ws, w.people.rm, {
        name: "x",
        kind: "normal",
        items: [{ kind: "transport", ref: "K4DK900224" }],
        stages: [{ id: "v", kind: "validate" }],
        via: "api",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("signed approval links", () => {
  it("open the stage they name, in their own workspace, until they expire", async () => {
    const w = await world();
    const { id } = await createRelease(w.c, w.ws, w.people.rm, {
      name: "Pricing sync",
      kind: "urgent",
      items: [{ kind: "cpi_package", ref: "com.kestrel.pricing", version: "2.1.0" }],
      via: "ui",
    });
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    const claims = {
      w: w.ws,
      r: id,
      s: "approve-cab",
      h: r.manifestHash ?? "",
      e: Math.floor(T0 / 1000) + 3600,
    };
    const token = signLink(KEY, claims);
    const view = await readApprovalLink(w.t.db, KEY, token, w.ws, T0);
    expect(view.stage).toMatchObject({ id: "approve-cab", status: "waiting" });
    await expect(readApprovalLink(w.t.db, KEY, token, w.other, T0)).rejects.toMatchObject({ status: 403 });
    await expect(readApprovalLink(w.t.db, KEY, token, w.ws, T0 + 3_601_000)).rejects.toMatchObject({
      status: 410,
    });
    await expect(
      readApprovalLink(w.t.db, KEY, `${token.split(".")[0]}.AAAA`, w.ws, T0),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      readApprovalLink(w.t.db, linkKey("another-secret-entirely-0000000000"), token, w.ws, T0),
    ).rejects.toMatchObject({ status: 400 });
  }, 60_000);
});
