/**
 * Around the release workflow (plan P8): the autopilot's proposal and its acceptance, editing the
 * change calendar while a release waits for its window, and approving from Slack as a linked member.
 */
import { createHmac } from "node:crypto";
import { LandscapeIndex } from "@triage/core";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { Engine, TestClock } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Actor,
  acceptProposal,
  addFreeze,
  addWindow,
  type CalendarContext,
  calendarChanged,
  createRelease,
  decide,
  getRelease,
  type IntegrationsContext,
  linkKey,
  linkSlackUser,
  listCalendar,
  listIntegrations,
  PgWorkflowStore,
  proposalWithin,
  proposeRelease,
  type ReleaseContext,
  releaseActivities,
  removeCalendarEntry,
  setEmail,
  setSlack,
  setTeams,
  slackAction,
  slackDecision,
  slackMessage,
  verifySlack,
} from "../src/index";
import { type TestPlatform, testPlatform } from "../src/testing";

const idx = new LandscapeIndex(demoLandscape());
const T0 = Date.UTC(2026, 11, 17, 14, 0); // Thursday, 15:00 in Berlin
const WINDOW = Date.UTC(2026, 11, 18, 1, 0); // Friday 02:00 in Berlin
const SECRET = "test-slack-signing-secret-0000";

async function world() {
  const t: TestPlatform = await testPlatform();
  const lena = await t.signUp("lena@acme.test", "Lena Brandt");
  const { workspaceId, organizationId } = await t.createOrg(lena, "Acme Retail");
  await t.db.update(schema.orgPlans).set({ plan: "team" });
  const meera = await t.signUp("meera@acme.test", "Meera Iyer");
  await t.db.insert(schema.members).values({ organizationId, userId: meera.userId, role: "cab" });
  const clock = new TestClock(T0);
  const engine = new Engine({
    store: new PgWorkflowStore(t.db),
    workflows: releaseWorkflows,
    activities: releaseActivities({
      db: t.db,
      landscape: () => idx,
      links: { key: linkKey("test-secret-00000000000000000000"), webUrl: "http://localhost:3040" },
    }),
    clock,
  });
  const c: ReleaseContext = {
    db: t.db,
    landscape: () => idx,
    workflows: {
      start: (r, ty, i) => engine.start(r, ty, i),
      signal: (r, n, p) => engine.signal(r, n, p),
      history: (r) => engine.history(r),
    },
    now: () => new Date(clock.now()),
  };
  const cal: CalendarContext = {
    db: t.db,
    systems: () => idx.landscape.systems.map((s) => s.sid),
    changed: async (ws) => void (await calendarChanged(c, ws)),
    now: () => clock.now(),
  };
  const rm: Actor = { type: "user", id: lena.userId, name: "Lena Brandt", role: "release_manager" };
  return { t, clock, engine, c, cal, ws: workspaceId, org: organizationId, rm, meera };
}

describe("release autopilot", () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("proposes what waits for production, in import order, for the next window", async () => {
    const p = await proposeRelease(w.t.db, () => idx, w.ws, { now: T0 });
    expect(p.route).toEqual({ test: "K4Q", production: "K4P" });
    expect(p.window).toMatchObject({ opensAt: new Date(WINDOW).toISOString(), openNow: false });
    expect(p.items.map((i) => `${i.ref}:${i.decision}`)).toEqual([
      "K4DK900224:PASS",
      "K4DK900231:PASS",
      "K4DK900240:PASS",
    ]);
    expect(p.left).toEqual([]);
    expect(p.notes.join(" ")).toContain("Import K4DK900224 before K4DK900231");
  });

  it("turns a person's pick into a release planned for the window, and proposes the rest next", async () => {
    await expect(acceptProposal(w.c, w.ws, w.rm, { refs: [] })).rejects.toMatchObject({ status: 400 });
    await expect(acceptProposal(w.c, w.ws, w.rm, { refs: ["K4DK999999"] })).rejects.toMatchObject({
      status: 409,
    });
    // Picked out of order: the release keeps the planner's.
    const { id } = await acceptProposal(w.c, w.ws, w.rm, { refs: ["K4DK900231", "K4DK900224"] });
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r).toMatchObject({
      via: "autopilot",
      plannedFor: new Date(WINDOW).toISOString(),
      name: "K4P window 2026-12-18",
    });
    expect(r.items.map((i) => i.ref)).toEqual(["K4DK900224", "K4DK900231"]);
    const next = await proposeRelease(w.t.db, () => idx, w.ws, { now: T0 });
    expect(next.items.map((i) => i.ref)).toEqual(["K4DK900240"]);
    expect(next.left).toEqual([
      { ref: "K4DK900231", reason: 'in the open release "K4P window 2026-12-18"' },
      { ref: "K4DK900224", reason: 'in the open release "K4P window 2026-12-18"' },
    ]);
  });
});

describe("the autopilot's simulation", () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("simulates the oldest waiting transports with what they need, and counts the rest", async () => {
    const land = new LandscapeIndex(demoLandscape());
    // The oldest is the hero change: it comes with the method it calls, which waits for K4P too.
    const p = await proposeRelease(w.t.db, () => land, w.ws, { now: T0, scan: 1 });
    expect(p.items.map((i) => `${i.ref}:${i.decision}`)).toEqual(["K4DK900224:PASS", "K4DK900231:PASS"]);
    expect(p.left).toEqual([]);
    expect(p.more).toBe(1);
    expect(p.basis).toBe(
      "3 transports wait for K4P outside open releases. The oldest 1 and 1 transport they need were planned for K4P and simulated in K4Q and K4P on top of this workspace's deploys.",
    );
  });

  it("simulates up to its object budget in import order, and leaves the rest for a later proposal", async () => {
    const land = new LandscapeIndex(demoLandscape());
    const p = await proposeRelease(w.t.db, () => land, w.ws, { now: T0, objects: 2 });
    expect(p.items.map((i) => i.ref)).toEqual(["K4DK900224", "K4DK900231"]);
    expect(p.left).toEqual([]);
    expect(p.more).toBe(1);
    expect(p.basis).toBe(
      "3 transports wait for K4P outside open releases. They were planned for K4P; those that fit in 2 changed objects, the most the autopilot simulates at once, were simulated in K4Q and K4P on top of this workspace's deploys, and 1 more waits for a later proposal.",
    );
  });

  it("leaves out a transport larger than its budget on its own, with what needs it", async () => {
    const l = structuredClone(demoLandscape());
    const big = l.transports.find((t) => t.id === "K4DK900224");
    if (!big) throw new Error("the sample has no K4DK900224");
    big.items = [...big.items, ...big.items];
    const land = new LandscapeIndex(l);
    const p = await proposeRelease(w.t.db, () => land, w.ws, { now: T0, objects: 1 });
    expect(p.left).toEqual([
      {
        ref: "K4DK900224",
        reason: "it changes 2 objects, more than the autopilot simulates at once (1): plan it on its own",
      },
      { ref: "K4DK900231", reason: "it needs K4DK900224, which is left out" },
    ]);
    expect(p.items.map((i) => i.ref)).toEqual(["K4DK900240"]);
    expect(p.more).toBe(0);
  });

  it("answers within a time limit while the simulation runs, and runs it once", async () => {
    const land = new LandscapeIndex(demoLandscape());
    let go = () => {};
    const held = new Promise<void>((resolve) => {
      go = resolve;
    });
    let prepared = 0;
    const prepare = async () => {
      prepared++;
      await held;
    };
    const ask = () => proposalWithin(w.t.db, () => land, w.ws, 20, { now: T0, prepare });
    expect(await ask()).toBeNull();
    expect(await ask()).toBeNull();
    go();
    const p = await proposeRelease(w.t.db, () => land, w.ws, { now: T0, prepare });
    expect(p.items).toHaveLength(3);
    expect(p.more).toBe(0);
    expect(await ask()).toEqual(p);
    // One simulation for all four requests: K4Q and K4P were prepared once.
    expect(prepared).toBe(2);
  });
});

describe("the change calendar", () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("starts with the default nightly window and refuses impossible entries", async () => {
    const cal = await listCalendar(w.t.db, w.ws, T0);
    expect(cal.defaults).toBe(true);
    expect(cal.windows).toEqual([
      expect.objectContaining({ systems: ["K4P"], start: "02:00", timeZone: "Europe/Berlin" }),
    ]);
    const bad = [
      { systems: ["K9X"], days: [1], start: "02:00", durationMinutes: 60, timeZone: "Europe/Berlin" },
      { systems: [], days: [7], start: "02:00", durationMinutes: 60, timeZone: "Europe/Berlin" },
      { systems: [], days: [1], start: "25:00", durationMinutes: 60, timeZone: "Europe/Berlin" },
      { systems: [], days: [1], start: "02:00", durationMinutes: 5, timeZone: "Europe/Berlin" },
      { systems: [], days: [1], start: "02:00", durationMinutes: 60, timeZone: "Mars/Olympus" },
    ];
    for (const b of bad) await expect(addWindow(w.cal, w.ws, w.rm, b)).rejects.toMatchObject({ status: 400 });
    await expect(
      addFreeze(w.cal, w.ws, w.rm, {
        systems: [],
        startsAt: "2026-12-20T00:00:00Z",
        endsAt: "2026-12-19T00:00:00Z",
        reason: "Backwards",
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      addFreeze(w.cal, w.ws, w.rm, {
        systems: [],
        startsAt: "2026-12-01T00:00:00Z",
        endsAt: "2026-12-02T00:00:00Z",
        reason: "Over already",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("moves a waiting release to an earlier window booked meanwhile, and holds it for a freeze", async () => {
    const { id } = await createRelease(w.c, w.ws, w.rm, {
      name: "Campaign pricing",
      kind: "normal",
      items: [{ kind: "transport", ref: "K4DK900224" }],
      via: "ui",
    });
    await w.engine.runUntilIdle();
    let hash = (await getRelease(w.t.db, w.ws, id)).manifestHash ?? "";
    await decide(w.c, w.ws, { ...w.rm, id: "qa-1", name: "Priya Nair", role: "qa" }, id, {
      stageId: "approve-qa",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
    });
    await w.engine.runUntilIdle();
    await decide(w.c, w.ws, { ...w.rm, id: "cab-1", name: "Meera Iyer", role: "cab" }, id, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
    });
    await w.engine.runUntilIdle();
    const windowOf = async () =>
      (await getRelease(w.t.db, w.ws, id)).stages.find((s) => s.id === "window-K4P")?.detail;
    expect(await windowOf()).toMatchObject({ opensAt: WINDOW });

    // Tonight 19:00-20:00 Berlin, booked now: the waiting release takes it.
    const evening = await addWindow(w.cal, w.ws, w.rm, {
      name: "Thursday evening",
      systems: ["K4P"],
      days: [4],
      start: "19:00",
      durationMinutes: 60,
      timeZone: "Europe/Berlin",
    });
    await w.engine.runUntilIdle();
    expect(await windowOf()).toMatchObject({ opensAt: Date.UTC(2026, 11, 17, 18, 0) });
    // Once the workspace books its own windows, the default one no longer applies.
    expect((await listCalendar(w.t.db, w.ws, T0)).windows.map((x) => x.name)).toEqual(["Thursday evening"]);

    // A freeze over that evening: the release waits for the window after it.
    const freeze = await addFreeze(w.cal, w.ws, w.rm, {
      systems: ["K4P"],
      startsAt: "2026-12-17T17:00:00Z",
      endsAt: "2026-12-17T20:00:00Z",
      reason: "Stock take",
    });
    await w.engine.runUntilIdle();
    expect(await windowOf()).toMatchObject({
      opensAt: Date.UTC(2026, 11, 24, 18, 0),
      freeze: { reason: "Stock take" },
    });

    // The freeze is lifted again: back to this evening, where it deploys.
    await removeCalendarEntry(w.cal, w.ws, w.rm, "freeze", freeze.id);
    await w.engine.runUntilIdle();
    expect(await windowOf()).toMatchObject({ opensAt: Date.UTC(2026, 11, 17, 18, 0) });
    w.clock.set(Date.UTC(2026, 11, 17, 18, 0));
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("done");
    expect(r.deployments.filter((d) => d.system === "K4P").map((d) => d.at)).toEqual([
      new Date(Date.UTC(2026, 11, 17, 18, 0)).toISOString(),
    ]);
    hash = "";
    await removeCalendarEntry(w.cal, w.ws, w.rm, "window", evening.id);
    expect((await listCalendar(w.t.db, w.ws, T0)).defaults).toBe(true);
    await expect(removeCalendarEntry(w.cal, w.ws, w.rm, "window", evening.id)).rejects.toMatchObject({
      status: 404,
    });
    const actions = await withWorkspace(w.t.db, w.ws, (tx) =>
      tx.select({ action: schema.auditEvents.action }).from(schema.auditEvents),
    );
    expect(actions.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "calendar.window_added",
        "calendar.freeze_added",
        "calendar.freeze_removed",
        "calendar.window_removed",
      ]),
    );
  }, 60_000);
});

describe("approving from Slack", () => {
  let w: Awaited<ReturnType<typeof world>>;
  const ic = (w: { t: TestPlatform }): IntegrationsContext => ({
    db: w.t.db,
    server: { slack: true, email: false },
    seal: async (_ws, _label, plain) => Buffer.from(`sealed:${plain}`),
    open: async (_ws, _label, sealed) => sealed.toString("utf8").replace(/^sealed:/, ""),
  });
  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("sets up the channels, refusing malformed ids and webhooks off Microsoft's hosts", async () => {
    const who = { type: "user" as const, id: w.rm.id, name: w.rm.name };
    await expect(setSlack(ic(w), w.ws, who, { teamId: "acme", channel: "C0RELEASES" })).rejects.toMatchObject(
      { status: 400 },
    );
    await setSlack(ic(w), w.ws, who, { teamId: "T0ACME", channel: "C0RELEASES" });
    await expect(
      setTeams(ic(w), w.ws, who, { webhookUrl: "https://attacker.example/hook" }),
    ).rejects.toMatchObject({ status: 400 });
    await setTeams(ic(w), w.ws, who, { webhookUrl: "https://acme.webhook.office.com/webhookb2/test-0000" });
    await expect(setEmail(ic(w), w.ws, who, { to: ["not-an-address"] })).rejects.toMatchObject({
      status: 400,
    });
    await setEmail(ic(w), w.ws, who, { to: ["CAB@acme.test", "cab@acme.test"] });
    await expect(
      linkSlackUser(ic(w), w.ws, w.org, who, {
        slackUserId: "U0MEERA",
        userId: "00000000-0000-4000-8000-00000000dead",
      }),
    ).rejects.toMatchObject({ status: 404 });
    await linkSlackUser(ic(w), w.ws, w.org, who, { slackUserId: "U0MEERA", userId: w.meera.userId });
    const v = await listIntegrations(ic(w), w.ws);
    expect(v).toMatchObject({
      slack: {
        enabled: true,
        teamId: "T0ACME",
        channel: "C0RELEASES",
        people: [{ slackUserId: "U0MEERA", name: "Meera Iyer" }],
      },
      teams: { enabled: true, host: "acme.webhook.office.com" },
      email: { enabled: true, to: ["cab@acme.test"] },
    });
    // The webhook URL is never in the audit log.
    const audit = await withWorkspace(w.t.db, w.ws, (tx) =>
      tx.select({ data: schema.auditEvents.data }).from(schema.auditEvents),
    );
    expect(JSON.stringify(audit)).not.toContain("webhook.office.com");
  });

  it("turns a signed button press by a linked CAB member into the approval signal", async () => {
    const { id } = await createRelease(w.c, w.ws, w.rm, {
      name: "Pricing sync",
      kind: "urgent",
      items: [{ kind: "cpi_package", ref: "com.kestrel.pricing", version: "2.1.0" }],
      via: "ui",
    });
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.stages.find((s) => s.id === "approve-cab")?.status).toBe("waiting");
    // The message TRiage posted carries the buttons; Slack sends the press back, signed.
    const message = slackMessage(
      {
        workspaceId: w.ws,
        releaseId: id,
        releaseName: r.name,
        urgent: true,
        stageId: "approve-cab",
        stageTitle: "CAB approval",
        role: "cab",
        dueAt: T0,
        manifestHash: r.manifestHash ?? "",
        summary: "1 CPI package",
        releaseUrl: "u",
        approveUrl: "a",
      },
      "C0RELEASES",
    );
    const value =
      (message.blocks as Array<{ elements?: Array<{ action_id: string; value?: string }> }>)
        .flatMap((b) => b.elements ?? [])
        .find((e) => e.action_id === "triage_approve")?.value ?? "";
    const press = (user: string, team = "T0ACME") =>
      `payload=${encodeURIComponent(JSON.stringify({ type: "block_actions", team: { id: team }, user: { id: user, name: user }, actions: [{ action_id: "triage_approve", value }] }))}`;
    const ts = String(Math.floor(Date.now() / 1000));
    const body = press("U0MEERA");
    const sig = `v0=${createHmac("sha256", SECRET).update(`v0:${ts}:${body}`).digest("hex")}`;
    expect(verifySlack(SECRET, ts, sig, body, Date.now())).toBe(true);

    // Someone not linked, or from another Slack workspace, decides nothing.
    expect(
      await slackDecision(
        w.c,
        slackAction(press("U0STRANGER")) as NonNullable<ReturnType<typeof slackAction>>,
      ),
    ).toMatchObject({ ok: false, text: expect.stringContaining("isn't linked") });
    expect(
      await slackDecision(
        w.c,
        slackAction(press("U0MEERA", "T0OTHER")) as NonNullable<ReturnType<typeof slackAction>>,
      ),
    ).toMatchObject({ ok: false, text: expect.stringContaining("isn't connected") });

    const reply = await slackDecision(w.c, slackAction(body) as NonNullable<ReturnType<typeof slackAction>>);
    expect(reply).toEqual({ ok: true, text: "Approved by Meera Iyer, from Slack." });
    // The signal is in the workflow's history, and the stage moves on.
    const history = await w.engine.history({ workspaceId: w.ws, id: `release:${id}` });
    expect(history.filter((e) => e.type === "signal").map((e) => (e as { name: string }).name)).toEqual([
      "approve",
    ]);
    await w.engine.runUntilIdle();
    const after = await getRelease(w.t.db, w.ws, id);
    expect(after.stages.find((s) => s.id === "approve-cab")?.status).toBe("passed");
    expect(after.approvals).toEqual([
      expect.objectContaining({ actor: "Meera Iyer", role: "cab", via: "slack", counted: true }),
    ]);
    // A second press on the same, now decided, stage is refused.
    expect(
      await slackDecision(w.c, slackAction(body) as NonNullable<ReturnType<typeof slackAction>>),
    ).toMatchObject({ ok: false, text: expect.stringContaining("Not recorded") });
  }, 60_000);
});
