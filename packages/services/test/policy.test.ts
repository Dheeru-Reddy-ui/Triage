/**
 * The release policy in TRiage (plan P9, ADR-025): what it's asked and when, what it records, how a
 * workspace changes it, and the backtest over a busy 90 days.
 */
import { LandscapeIndex } from "@triage/core";
import { schema, verifyAudit, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { BUILTIN_FILES, CONFIG_PATH, checkPack, type PolicyInput, ReleasePolicy } from "@triage/policies";
import { Engine, TestClock } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Actor,
  activatePolicy,
  addFreeze,
  buildInput,
  createPolicy,
  createPolicyEngine,
  createRelease,
  decide,
  getDecision,
  getPolicy,
  getRelease,
  linkKey,
  listBacktests,
  listDecisions,
  listPolicyVersions,
  overrideStage,
  PgWorkflowStore,
  type PolicyContext,
  type PolicyEngine,
  policyPack,
  type ReleaseContext,
  releaseActivities,
  retirePolicy,
  runBacktest,
  ServiceError,
  startDemo,
  testPolicy,
} from "../src/index";
import { type TestPlatform, testPlatform } from "../src/testing";

const idx = new LandscapeIndex(demoLandscape());
// Thursday 17 December 2026, 15:00 in Berlin.
const T0 = Date.UTC(2026, 11, 17, 14, 0);
// The next nightly window in production: Friday 02:00 Berlin, 01:00 UTC.
const WINDOW = Date.UTC(2026, 11, 18, 1, 0);
const KEY = linkKey("test-only-auth-secret-0123456789abcdef");
const ITEMS = [
  { kind: "transport" as const, ref: "K4DK900231" },
  { kind: "transport" as const, ref: "K4DK900224" },
  { kind: "transport" as const, ref: "K4DK900240" },
];
const LINK = "https://ci.acme.test/runs/4711";
const PASSED = ["SD-PRICE", "SD-CAMPAIGN", "SD-ORDER", "SD-REPORT", "SD-AUTH", "SD-DISCOUNT", "SD-LIMIT"].map(
  (test) => ({ test, result: "passed" as const }),
);
const SHIPPED = JSON.parse(BUILTIN_FILES[CONFIG_PATH] ?? "{}") as {
  controls: Record<string, string>;
  [k: string]: unknown;
};
const configWith = (patch: Record<string, unknown>) =>
  `${JSON.stringify({ ...SHIPPED, ...patch }, null, 2)}\n`;

type Persona = "meera" | "sara" | "arjun" | "kiran" | "priya";

interface World {
  t: TestPlatform;
  clock: TestClock;
  engine: Engine;
  policy: PolicyEngine;
  c: ReleaseContext;
  pc: PolicyContext;
  ws: string;
  as: Record<Persona, Actor>;
}

/** A visitor's demo workspace with the policy on: personas share the visitor's user id. */
async function world(base?: Record<string, string>): Promise<World> {
  const t = await testPlatform();
  const v = await t.visitor();
  const { workspaceId } = await startDemo(t, v.headers);
  const clock = new TestClock(T0);
  const policy = createPolicyEngine(base ? { base } : {});
  const engine = new Engine({
    store: new PgWorkflowStore(t.db),
    workflows: releaseWorkflows,
    activities: releaseActivities({
      db: t.db,
      landscape: () => idx,
      links: { key: KEY, webUrl: "http://localhost:3040" },
      policy,
    }),
    clock,
    owner: "test-worker",
  });
  const now = () => new Date(clock.now());
  const c: ReleaseContext = {
    db: t.db,
    landscape: () => idx,
    workflows: {
      start: (r, type, input) => engine.start(r, type, input),
      signal: (r, n, p) => engine.signal(r, n, p),
      history: (r) => engine.history(r),
    },
    now,
    policy,
  };
  const persona = (name: string, role: string): Actor => ({ type: "demo", id: v.userId, name, role });
  return {
    t,
    clock,
    engine,
    policy,
    c,
    pc: { db: t.db, engine: policy, now },
    ws: workspaceId,
    as: {
      meera: persona("Meera", "release_manager"),
      sara: persona("Sara", "qa"),
      arjun: persona("Arjun", "cab"),
      kiran: persona("Kiran", "admin"),
      priya: persona("Priya", "developer"),
    },
  };
}

const stageStatus = (r: Awaited<ReturnType<typeof getRelease>>) =>
  Object.fromEntries(r.stages.map((s) => [s.id, s.status]));

async function startRelease(w: World, by: Actor = w.as.meera, name = "Campaign pricing") {
  const { id } = await createRelease(w.c, w.ws, by, { name, kind: "normal", items: ITEMS, via: "ui" });
  await w.engine.runUntilIdle();
  const r = await getRelease(w.t.db, w.ws, id);
  return { id, hash: r.manifestHash ?? "" };
}

/** The policy's refusal: its message and findings. */
async function refusal(p: Promise<unknown>) {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ServiceError);
  const err = e as ServiceError;
  expect(err.status).toBe(403);
  expect(err.code).toBe("policy_denied");
  const d = err.details as {
    decision: string;
    deny: Array<{ control: string; rule: string; message: string }>;
  };
  return {
    message: err.message,
    decision: d.decision,
    rules: d.deny.map((f) => `${f.control}.${f.rule}`),
    deny: d.deny,
  };
}

/** Saves a version and activates it (the pack's tests run on both). */
async function activate(w: World, path: string, source: string, by: Actor = w.as.kiran) {
  const v = await createPolicy(w.pc, w.ws, by, { path, source, message: "test" });
  expect(v.tests?.ok).toBe(true);
  return activatePolicy(w.pc, w.ws, by, v.id);
}

describe("what the policy is told", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("describes the release, its changes as the landscape has them, and who acts", async () => {
    const { id } = await startRelease(w);
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.stages.map((s) => s.id)).toContain("policy-K4P");
    const input = await withWorkspace(w.t.db, w.ws, (tx) =>
      buildInput(tx, {
        workspaceId: w.ws,
        releaseId: id,
        idx,
        now: new Date(T0),
        point: "deploy",
        system: "K4P",
      }),
    );
    expect(input.actor).toEqual({
      key: "persona:meera",
      name: "Meera",
      role: "release_manager",
      sap: "MEERA",
    });
    expect(input.release).toMatchObject({
      id,
      name: "Campaign pricing",
      kind: "normal",
      manifest_hash: r.manifestHash,
    });
    expect(input.release.stages.find((s) => s.id === "policy-K4P")).toEqual({
      id: "policy-K4P",
      kind: "policy",
      system: "K4P",
    });
    const byRef = Object.fromEntries(input.items.map((i) => [i.ref, i]));
    for (const ref of ["K4DK900224", "K4DK900231", "K4DK900240"]) {
      const t = idx.transport(ref);
      expect(byRef[ref]).toMatchObject({ kind: "transport", ticket: t.ticket, author: t.author });
      expect(byRef[ref]?.objects.map((o) => o.key).sort()).toEqual(t.items.map((i) => i.key).sort());
      for (const o of byRef[ref]?.objects ?? []) {
        expect(o.package ?? undefined).toBe(idx.packageOf(o.key));
        // The demo's objects are all in the customer namespace.
        expect(o.standard).toBeUndefined();
      }
    }
    expect(input.approvals).toEqual([]);
    expect(input.deploy).toEqual({ system: "K4P", production: true });
    expect(input.landscape).toMatchObject({
      ticket_pattern: expect.any(String),
      critical_tables: expect.any(Array),
    });
  });
});

describe("a release under the policy", () => {
  let w: World;
  let id: string;
  let hash: string;
  beforeAll(async () => {
    w = await world();
    ({ id, hash } = await startRelease(w));
  }, 60_000);

  it("refuses QA's sign-off without test evidence, and records why", async () => {
    const no = await refusal(
      decide(w.c, w.ws, w.as.sara, id, {
        stageId: "approve-qa",
        decision: "approve",
        manifestHash: hash,
        via: "ui",
      }),
    );
    expect(no.rules).toEqual(["evidence.missing"]);
    expect(no.message).toBe(
      "the release policy denies this: qa approvals attach test evidence, and Sara's (approve-qa) has none",
    );
    const d = await getDecision(w.pc, w.ws, no.decision);
    expect(d).toMatchObject({ point: "approve", stageId: "approve-qa", allow: false, actor: "Sara" });
    expect((d.input as unknown as PolicyInput).approval?.by.key).toBe("persona:sara");
    // Nothing reached the workflow: the stage still waits.
    expect(stageStatus(await getRelease(w.t.db, w.ws, id))["approve-qa"]).toBe("waiting");
  });

  it("requires passing runs alongside a link for an affected suite", async () => {
    const denied = await refusal(
      decide(w.c, w.ws, w.as.sara, id, {
        stageId: "approve-qa",
        decision: "approve",
        manifestHash: hash,
        via: "ui",
        evidence: { link: LINK },
      }),
    );
    expect(new Set(denied.rules)).toEqual(new Set(["evidence.affected_test"]));
    const ok = await decide(w.c, w.ws, w.as.sara, id, {
      stageId: "approve-qa",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
      evidence: { link: LINK, runs: PASSED },
    });
    expect(ok.policy?.decision).toEqual(expect.any(String));
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(stageStatus(r)["approve-qa"]).toBe("passed");
    expect(r.approvals[0]).toMatchObject({ actor: "Sara", evidence: { link: LINK } });
  });

  it("refuses an unsigned CAB approval, until the workspace makes signatures a warning", async () => {
    const no = await refusal(
      decide(w.c, w.ws, w.as.arjun, id, {
        stageId: "approve-cab",
        decision: "approve",
        manifestHash: hash,
        via: "ui",
      }),
    );
    expect(no.rules).toEqual(["signatures.unsigned"]);
    await activate(w, CONFIG_PATH, configWith({ controls: { ...SHIPPED.controls, signatures: "warn" } }));
    const ok = await decide(w.c, w.ws, w.as.arjun, id, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
    });
    expect(ok.policy?.warn.map((f) => `${f.control}.${f.rule}`)).toEqual(["signatures.unsigned"]);
  });

  it("decides before production in its own stage, then the release waits for the window", async () => {
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(stageStatus(r)).toMatchObject({ "policy-K4P": "passed", "window-K4P": "waiting" });
    const stage = r.stages.find((s) => s.id === "policy-K4P");
    expect(stage?.detail).toMatchObject({ deny: [], problems: [] });
    expect(((stage?.detail?.warn ?? []) as Array<{ rule: string }>).map((f) => f.rule)).toEqual(["unsigned"]);
    const deploy = r.policy.find((d) => d.point === "deploy");
    expect(deploy).toMatchObject({ stageId: "policy-K4P", allow: true, actor: "Meera" });
    const tally = (point: string, allow: boolean) =>
      r.policy.filter((d) => d.point === point && d.allow === allow).length;
    expect([tally("approve", false), tally("approve", true), tally("deploy", true)]).toEqual([3, 2, 1]);
    w.clock.set(WINDOW);
    await w.engine.runUntilIdle();
    expect(stageStatus(await getRelease(w.t.db, w.ws, id))["verify-K4P"]).toBe("passed");
  });

  it("puts every decision in the audit chain, which still verifies", async () => {
    const events = await withWorkspace(w.t.db, w.ws, (tx) =>
      tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.subjectId, id)),
    );
    const actions = events.map((e) => e.action);
    expect(actions.filter((a) => a === "policy.denied")).toHaveLength(3);
    expect(actions.filter((a) => a === "policy.allowed")).toHaveLength(3);
    expect((await withWorkspace(w.t.db, w.ws, (tx) => verifyAudit(tx, w.ws))).ok).toBe(true);
    const page = await listDecisions(w.pc, w.ws, { limit: 2 });
    expect(page.decisions).toHaveLength(2);
    const rest = await listDecisions(w.pc, w.ws, { before: page.next ?? "" });
    expect(rest.decisions.length).toBeGreaterThanOrEqual(3);
    expect((await listDecisions(w.pc, w.ws, { allow: false })).decisions).toHaveLength(3);
  });
});

describe("separation of duties", () => {
  let w: World;
  let id: string;
  let hash: string;
  beforeAll(async () => {
    w = await world();
    await activate(w, CONFIG_PATH, configWith({ controls: { ...SHIPPED.controls, signatures: "warn" } }));
    // Kiran builds the release, and will approve it as the CAB.
    ({ id, hash } = await startRelease(w, w.as.kiran, "Kiran's release"));
  }, 60_000);

  it("refuses a second approval by the same person", async () => {
    const qa = {
      stageId: "approve-qa",
      decision: "approve" as const,
      manifestHash: hash,
      via: "ui" as const,
    };
    await decide(w.c, w.ws, w.as.kiran, id, { ...qa, evidence: { link: LINK, runs: PASSED } });
    await w.engine.runUntilIdle();
    const no = await refusal(
      decide(w.c, w.ws, w.as.kiran, id, {
        stageId: "approve-cab",
        decision: "approve",
        manifestHash: hash,
        via: "ui",
      }),
    );
    expect(no.rules).toEqual(["sod.one_approval"]);
  });

  it("blocks the release before production when its builder approved it", async () => {
    await decide(w.c, w.ws, w.as.arjun, id, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
    });
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("blocked");
    expect(stageStatus(r)).toMatchObject({ "policy-K4P": "blocked", "window-K4P": "pending" });
    const detail = r.stages.find((s) => s.id === "policy-K4P")?.detail as {
      deny: Array<{ control: string; rule: string }>;
      problems: string[];
    };
    expect(detail.deny.map((f) => `${f.control}.${f.rule}`)).toEqual(["sod.approver_deploys"]);
    expect(detail.problems).toEqual(["Kiran approved approve-qa, so can't deploy this release"]);
  });

  it("lets only an admin override the policy's denial", async () => {
    const no = await refusal(
      overrideStage(w.c, w.ws, w.as.meera, id, {
        stageId: "policy-K4P",
        justification: "Kiran was covering for QA during the holidays",
      }),
    );
    expect(no.rules).toEqual(["override.policy_stage"]);
    // Kiran is an admin who wrote none of the changes: the override goes through (and is audited).
    await overrideStage(w.c, w.ws, w.as.kiran, id, {
      stageId: "policy-K4P",
      justification: "QA was covered by an admin over the holidays; reviewed by the CAB",
    });
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(stageStatus(r)).toMatchObject({ "policy-K4P": "overridden", "window-K4P": "waiting" });
  });

  it("knows a person's SAP users from the configuration", async () => {
    await activate(
      w,
      CONFIG_PATH,
      configWith({
        controls: { ...SHIPPED.controls, signatures: "warn" },
        people: { "persona:sara": ["PRIYA"] },
      }),
    );
    const { id: other, hash: h } = await startRelease(w, w.as.meera, "Second release");
    const no = await refusal(
      decide(w.c, w.ws, w.as.sara, other, {
        stageId: "approve-qa",
        decision: "approve",
        manifestHash: h,
        via: "ui",
        evidence: { link: LINK, runs: PASSED },
      }),
    );
    expect(no.rules).toEqual(["sod.author"]);
    expect(no.deny[0]?.message).toBe("Sara wrote K4DK900231, so can't approve this release");
  });
});

describe("a change freeze", () => {
  let w: World;
  let id: string;
  beforeAll(async () => {
    w = await world();
    await activate(w, CONFIG_PATH, configWith({ controls: { ...SHIPPED.controls, signatures: "warn" } }));
    let hash: string;
    ({ id, hash } = await startRelease(w));
    const base = { decision: "approve" as const, manifestHash: hash, via: "ui" as const };
    await decide(w.c, w.ws, w.as.sara, id, {
      ...base,
      stageId: "approve-qa",
      evidence: { link: LINK, runs: PASSED },
    });
    await w.engine.runUntilIdle();
    await addFreeze(
      { db: w.t.db, systems: () => ["K4D", "K4Q", "K4P"], now: () => w.clock.now() },
      w.ws,
      w.as.meera,
      {
        systems: ["K4P"],
        startsAt: new Date(T0).toISOString(),
        endsAt: "2027-01-05T00:00:00Z",
        reason: "Year-end close",
      },
    );
    await decide(w.c, w.ws, w.as.arjun, id, { ...base, stageId: "approve-cab" });
    await w.engine.runUntilIdle();
  }, 60_000);

  it("tells the policy stage about it, which lets the release wait for its window", async () => {
    const r = await getRelease(w.t.db, w.ws, id);
    expect(stageStatus(r)).toMatchObject({ "policy-K4P": "passed", "window-K4P": "waiting" });
    const warn = r.stages.find((s) => s.id === "policy-K4P")?.detail?.warn as Array<{
      rule: string;
      message: string;
    }>;
    expect(warn.find((f) => f.rule === "waits")?.message).toBe(
      "K4P is frozen until 2027-01-05T00:00:00.000Z (Year-end close); the release's window waits for the freeze to end",
    );
  });

  it("lets only an admin override the window while it holds", async () => {
    const no = await refusal(
      overrideStage(w.c, w.ws, w.as.meera, id, {
        stageId: "window-K4P",
        justification: "Campaign starts Monday",
      }),
    );
    expect(no.rules).toEqual(["freeze.override"]);
    await overrideStage(w.c, w.ws, w.as.kiran, id, {
      stageId: "window-K4P",
      justification: "Approved by the CFO for the campaign",
    });
    await w.engine.runUntilIdle();
    expect(stageStatus(await getRelease(w.t.db, w.ws, id))["verify-K4P"]).toBe("passed");
  });
});

describe("a pack that can't decide", () => {
  it("denies, with the reason, and records the decision", async () => {
    const broken = { ...BUILTIN_FILES, "triage/release.rego": "package triage.release\n\nallow := true\n" };
    // Its own tests aren't run here: the engine is given the files as they are.
    const w = await world(broken);
    const { id, hash } = await startRelease(w);
    const no = await refusal(
      decide(w.c, w.ws, w.as.sara, id, {
        stageId: "approve-qa",
        decision: "approve",
        manifestHash: hash,
        via: "ui",
        evidence: { link: LINK, runs: PASSED },
      }),
    );
    expect(no.rules).toEqual(["engine.error"]);
    expect(no.message).toMatch(/decision is undefined/);
    const d = await getDecision(w.pc, w.ws, no.decision);
    // The pack compiled, so the decision names it; it just couldn't decide.
    expect(d).toMatchObject({ allow: false, packHash: new ReleasePolicy(broken).hash });
  }, 60_000);
});

describe("versions of the pack", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("start as drafts with the pack's tests run, and the pack shows them", async () => {
    const before = await policyPack(w.pc, w.ws);
    expect(before.hash).toBe(new ReleasePolicy().hash);
    expect(before.files.find((f) => f.path === CONFIG_PATH)).toMatchObject({ builtin: true, version: null });
    const v = await createPolicy(w.pc, w.ws, w.as.kiran, {
      path: CONFIG_PATH,
      source: configWith({ controls: { ...SHIPPED.controls, ticket: "warn" } }),
      message: "tickets warn while the new tracker rolls out",
    });
    expect(v).toMatchObject({ version: 1, status: "draft", tests: { ok: true, failed: 0 } });
    expect(v.tests?.passed).toBeGreaterThan(70);
    const after = await policyPack(w.pc, w.ws);
    expect(after.hash).toBe(before.hash);
    expect(after.drafts.map((d) => d.id)).toEqual([v.id]);
    const tickets = await testPolicy(w.pc, w.ws, v.id, "ticket_test");
    expect([tickets.ok, tickets.passed, tickets.failed]).toEqual([true, 5, 0]);
  });

  it("become active only while the tests pass, retiring the version before", async () => {
    const v1 = (await listPolicyVersions(w.pc, w.ws, CONFIG_PATH))[0];
    const a1 = await activatePolicy(w.pc, w.ws, w.as.kiran, v1?.id ?? "");
    expect(a1).toMatchObject({ version: 1, status: "active" });
    const pack = await policyPack(w.pc, w.ws);
    expect(pack.hash).toBe(a1.packHash);
    expect(pack.controls.ticket).toBe("warn");
    const v2 = await createPolicy(w.pc, w.ws, w.as.kiran, {
      path: CONFIG_PATH,
      source: configWith({ controls: { ...SHIPPED.controls, ticket: "off" } }),
    });
    await activatePolicy(w.pc, w.ws, w.as.kiran, v2.id);
    const versions = await listPolicyVersions(w.pc, w.ws, CONFIG_PATH);
    expect(versions.map((x) => [x.version, x.status])).toEqual([
      [2, "active"],
      [1, "retired"],
    ]);
  });

  it("refuse a change the pack's tests catch", async () => {
    // Dropping the author rule from separation of duties: sod_test notices.
    const sod = BUILTIN_FILES["triage/controls/sod.rego"] ?? "";
    const weakened = sod.replace(/findings contains f if \{\n\tacting\n[\s\S]*?\n\}\n/, "");
    expect(weakened).not.toBe(sod);
    const v = await createPolicy(w.pc, w.ws, w.as.kiran, {
      path: "triage/controls/sod.rego",
      source: weakened,
    });
    expect(v.tests).toMatchObject({ ok: false });
    expect(v.tests?.failures.map((f) => f.name)).toContain(
      "triage.controls.sod_test.test_an_author_doesnt_approve_their_change",
    );
    const e = await activatePolicy(w.pc, w.ws, w.as.kiran, v.id).catch((x: unknown) => x);
    expect(e).toMatchObject({ status: 409, code: "tests_failed" });
  });

  it("checks paths, JSON and repeats", async () => {
    const bad = (input: { path: string; source: string }) =>
      createPolicy(w.pc, w.ws, w.as.kiran, input).catch((x: unknown) => x as ServiceError);
    expect(await bad({ path: "../etc/passwd", source: "x" })).toMatchObject({ status: 400 });
    expect(await bad({ path: "triage/config/data.json", source: "{" })).toMatchObject({ status: 400 });
    expect(
      await bad({ path: "triage/release.rego", source: BUILTIN_FILES["triage/release.rego"] ?? "" }),
    ).toMatchObject({
      status: 409,
    });
  });

  it("retire back to the shipped file, and the audit chain has every step", async () => {
    const active = (await listPolicyVersions(w.pc, w.ws, CONFIG_PATH)).find((x) => x.status === "active");
    const r = await retirePolicy(w.pc, w.ws, w.as.kiran, active?.id ?? "");
    expect(r.packHash).toBe(new ReleasePolicy().hash);
    expect((await getPolicy(w.pc, w.ws, active?.id ?? "")).status).toBe("retired");
    const events = await withWorkspace(w.t.db, w.ws, (tx) =>
      tx
        .select({ action: schema.auditEvents.action })
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.subjectType, "policy")),
    );
    const count = (a: string) => events.filter((e) => e.action === a).length;
    expect([count("policy.drafted"), count("policy.activated"), count("policy.retired")]).toEqual([3, 2, 1]);
    expect((await withWorkspace(w.t.db, w.ws, (tx) => verifyAudit(tx, w.ws))).ok).toBe(true);
  });
});

describe("the backtest", () => {
  let w: World;
  // The fixtures' inputs as templates for a busy log: their answers under the shipped pack are
  // the labels the replay must reproduce.
  const program = checkPack(BUILTIN_FILES);
  if (!program.ok) throw new Error("the shipped pack doesn't compile");
  const fixture = (name: string) =>
    program.program.evaluate(`data.triage.fixtures.${name}`).value as PolicyInput;
  const unsigned = <T extends { signed?: unknown }>(a: T) => ({ ...a, signed: null });
  const deploy = fixture("deploy");
  const approve = fixture("approve");
  const templates: PolicyInput[] = [
    deploy,
    approve,
    fixture("override"),
    // Denied by signatures alone: a deploy after an unsigned CAB approval, and the approval itself.
    { ...deploy, approvals: deploy.approvals.map((a) => (a.role === "cab" ? unsigned(a) : a)) },
    { ...approve, approval: approve.approval ? unsigned(approve.approval) : undefined },
    // Denied by separation of duties: Priya deploying her own change.
    { ...deploy, actor: fixture("priya") as unknown as PolicyInput["actor"] },
  ];
  const shipped = new ReleasePolicy();
  const labels = templates.map((t) => shipped.decide(t));
  const PER_TEMPLATE = 1500;
  const TO = new Date(Date.UTC(2026, 11, 17, 12, 0));

  beforeAll(async () => {
    w = await world();
    // Six decisions, then 1,500 copies of each spread over the 90 days before TO: 9,000 in the window.
    await withWorkspace(w.t.db, w.ws, async (tx) => {
      await tx.insert(schema.policyDecisions).values(
        templates.map((input, i) => ({
          workspaceId: w.ws,
          point: input.point,
          actorId: input.actor.key,
          actorName: input.actor.name,
          allow: labels[i]?.allow ?? false,
          deny: labels[i]?.deny ?? [],
          warn: labels[i]?.warn ?? [],
          input,
          inputHash: `template-${i}`,
          packHash: shipped.hash,
          versions: {},
          durationMs: 0,
          createdAt: new Date(TO.getTime() + 60_000),
        })),
      );
      await tx.execute(sql`
        INSERT INTO policy_decisions (workspace_id, release_id, point, stage_id, actor_id, actor_name, allow,
          deny, warn, input, input_hash, pack_hash, versions, duration_ms, created_at)
        SELECT d.workspace_id, d.release_id, d.point, d.stage_id, d.actor_id, d.actor_name, d.allow,
          d.deny, d.warn,
          jsonb_set(d.input, '{now}', to_jsonb(to_char(x.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))),
          d.input_hash || '-' || g.n, d.pack_hash, d.versions, d.duration_ms, x.at
        FROM policy_decisions d
        CROSS JOIN generate_series(1, ${PER_TEMPLATE}::int) AS g(n)
        CROSS JOIN LATERAL (SELECT ${TO.toISOString()}::timestamptz - make_interval(secs => g.n * 5184.0 - 1) AS at) x
        WHERE d.workspace_id = ${w.ws}::uuid`);
    });
  }, 120_000);

  it("replays 90 days of decisions under the shipped pack without a difference", async () => {
    const v = await createPolicy(w.pc, w.ws, w.as.kiran, {
      path: "triage/release.rego",
      source: `${BUILTIN_FILES["triage/release.rego"] ?? ""}\n# A comment changes nothing.\n`,
    });
    const r = await runBacktest(w.pc, w.ws, w.as.kiran, v.id, { to: TO });
    expect(r.decisions).toBe(templates.length * PER_TEMPLATE);
    expect([r.newlyDenied, r.newlyAllowed, r.errors]).toEqual([0, 0, 0]);
    const deniedPerTemplate = labels.filter((l) => !l.allow).length;
    expect(r.denied).toBe(deniedPerTemplate * PER_TEMPLATE);
    expect(r.byRule["signatures.unsigned"]?.deny).toBe(2 * PER_TEMPLATE);
    expect(r.byRule["sod.author"]?.deny).toBe(PER_TEMPLATE);
  }, 60_000);

  it("shows what making signatures a warning would let through, within its time limit", async () => {
    const v = await createPolicy(w.pc, w.ws, w.as.kiran, {
      path: CONFIG_PATH,
      source: configWith({ controls: { ...SHIPPED.controls, signatures: "warn" } }),
    });
    const r = await runBacktest(w.pc, w.ws, w.as.kiran, v.id, { to: TO });
    expect(r.decisions).toBe(9000);
    // The two templates denied only for their signatures now pass; Priya's deploy still doesn't.
    expect(r.newlyAllowed).toBe(2 * PER_TEMPLATE);
    expect(r.newlyDenied).toBe(0);
    expect(r.byRule["signatures.unsigned"]).toEqual({ deny: 0, warn: 2 * PER_TEMPLATE });
    expect(r.samples.length).toBe(25);
    expect(r.samples[0]).toMatchObject({ before: { allow: false }, after: { allow: true } });
    // The plan's limit is 5 seconds. A CI runner shares its few cores with the other packages' tests,
    // so there this only catches a replay that became several times slower.
    expect(r.durationMs).toBeLessThan(process.env.CI ? 20_000 : 5000);
    console.log(`backtest: ${r.decisions} decisions in ${r.durationMs} ms`);
    const listed = await listBacktests(w.pc, w.ws);
    expect(listed.map((b) => b.id)).toContain(r.id);
  }, 60_000);

  it("refuses a window it can't replay", async () => {
    const v = (await listPolicyVersions(w.pc, w.ws))[0];
    const e = await runBacktest(w.pc, w.ws, w.as.kiran, v?.id ?? "", { days: 400 }).catch((x: unknown) => x);
    expect(e).toMatchObject({ status: 400 });
  });
});
