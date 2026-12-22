/**
 * The release API (plan P8, G.3) through the whole app: who may build, approve, override, deploy and
 * roll back; Slack's signed button press reaching the workflow as a signal (done-when 2); the
 * calendar, the autopilot and signed approval links. The engine runs in the test, on a test clock.
 */
import { createHmac } from "node:crypto";
import { LandscapeIndex } from "@triage/core";
import { schema } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { linkKey, PgWorkflowStore, releaseActivities, signLink } from "@triage/services";
import { Engine, TestClock } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import { beforeAll, describe, expect, it } from "vitest";
import { type Harness, harness, type Session } from "./helpers";

const L = demoLandscape();
const idx = new LandscapeIndex(L);
const T0 = Date.UTC(2026, 11, 17, 14, 0);
const SLACK = "test-slack-signing-secret-0000";
const KEY = linkKey("test-only-auth-secret-0123456789abcdef");

interface World {
  h: Harness;
  engine: Engine;
  clock: TestClock;
  ws: string;
  admin: Session;
  priya: Session;
  meera: Session;
  omar: Session;
  ids: Record<string, string>;
}

async function world(): Promise<World> {
  const clock = new TestClock(T0);
  let engine: Engine | undefined;
  const h = await harness(
    {
      reviews: { landscape: () => L },
      releases: {
        workflows: {
          start: (r, t, i) => (engine as Engine).start(r, t, i),
          signal: (r, n, p) => (engine as Engine).signal(r, n, p),
          history: (r) => (engine as Engine).history(r),
        },
        linkKey: KEY,
        slackSigningSecret: SLACK,
        server: { slack: true, email: false },
      },
    },
    { platform: { now: () => new Date(clock.now()) } },
  );
  engine = new Engine({
    store: new PgWorkflowStore(h.t.db),
    workflows: releaseWorkflows,
    activities: releaseActivities({
      db: h.t.db,
      landscape: () => idx,
      links: { key: KEY, webUrl: "http://localhost:3040" },
    }),
    clock,
  });
  const admin = await h.t.signUp("lena@acme.test", "Lena Brandt");
  const { workspaceId, organizationId } = await h.t.createOrg(admin, "Acme Retail");
  await h.t.db.update(schema.orgPlans).set({ plan: "team" });
  const member = async (email: string, name: string, role: string) => {
    const s = await h.t.signUp(email, name);
    await h.t.db.insert(schema.members).values({ organizationId, userId: s.userId, role });
    return s;
  };
  const priya = await member("priya@acme.test", "Priya Nair", "qa");
  const meera = await member("meera@acme.test", "Meera Iyer", "cab");
  const omar = await member("omar@acme.test", "Omar Haddad", "developer");
  return {
    h,
    engine,
    clock,
    ws: workspaceId,
    admin,
    priya,
    meera,
    omar,
    ids: { admin: admin.userId, priya: priya.userId, meera: meera.userId, omar: omar.userId },
  };
}

type Detail = {
  id: string;
  status: string;
  manifestHash: string;
  stages: Array<{ id: string; status: string; detail: Record<string, unknown> | null }>;
  approvals: Array<{ stageId: string; actor: string; via: string; role: string }>;
};

const slackPress = (value: string, user = "U0MEERA", team = "T0ACME", ts = Math.floor(Date.now() / 1000)) => {
  const body = `payload=${encodeURIComponent(JSON.stringify({ type: "block_actions", team: { id: team }, user: { id: user, name: user }, actions: [{ action_id: "triage_approve", value }] }))}`;
  const sig = `v0=${createHmac("sha256", SLACK).update(`v0:${ts}:${body}`).digest("hex")}`;
  return {
    body,
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-slack-request-timestamp": String(ts),
      "x-slack-signature": sig,
    },
  };
};

describe("releases through the API", () => {
  let w: World;
  let id: string;
  const get = async (as: Session = w.admin) =>
    (await (await w.h.req("GET", `/v1/releases/${id}`, { as })).json()) as Detail;
  const stage = (d: Detail, s: string) => d.stages.find((x) => x.id === s)?.status;
  const retrofits = async () => {
    const r = await w.h.req("GET", "/v1/retrofit", { as: w.admin });
    expect(r.status).toBe(200);
    return ((await r.json()) as { items: Array<{ change: string; stages: string[] }> }).items.filter(
      (x) => x.change === "K4DK900240",
    );
  };

  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("builds a release only with the right to, and runs it to QA's sign-off", async () => {
    const body = {
      name: "Campaign pricing",
      items: [
        { kind: "transport", ref: "K4DK900224" },
        { kind: "transport", ref: "K4DK900231" },
        { kind: "transport", ref: "K4DK900240" },
      ],
    };
    expect((await w.h.req("POST", "/v1/releases", { as: w.omar, body })).status).toBe(403);
    expect((await w.h.req("POST", "/v1/releases", { body })).status).toBe(401);
    expect(
      (await w.h.req("POST", "/v1/releases", { as: w.admin, body: { ...body, items: [] } })).status,
    ).toBe(400);
    const res = await w.h.req("POST", "/v1/releases", { as: w.admin, body });
    expect(res.status).toBe(201);
    ({ id } = (await res.json()) as { id: string });
    await w.engine.runUntilIdle();
    const d = await get();
    expect(stage(d, "deploy-K4Q")).toBe("passed");
    expect(await retrofits()).toMatchObject([{ stages: ["K4Q"] }]);
    expect(stage(d, "approve-qa")).toBe("waiting");
    const list = (await (await w.h.req("GET", "/v1/releases", { as: w.omar })).json()) as {
      releases: Array<{ id: string; status: string }>;
    };
    expect(list.releases).toEqual([expect.objectContaining({ id, status: "waiting" })]);
    const inbox = async (as: Session) =>
      (
        (await (await w.h.req("GET", "/v1/approvals", { as })).json()) as {
          approvals: Array<{ stageId: string }>;
        }
      ).approvals;
    expect(await inbox(w.priya)).toEqual([expect.objectContaining({ releaseId: id, stageId: "approve-qa" })]);
    expect(await inbox(w.meera)).toEqual([]);
  });

  it("takes QA's sign-off from QA only, and never from an API token", async () => {
    const d = await get();
    const decision = { stageId: "approve-qa", decision: "approve", manifestHash: d.manifestHash };
    expect(
      (await w.h.req("POST", `/v1/releases/${id}/approvals`, { as: w.omar, body: decision })).status,
    ).toBe(403);
    const token = await w.h.token(w.ws, w.ids.admin as string, ["releases:read", "releases:write"]);
    const byToken = await w.h.req("POST", `/v1/releases/${id}/approvals`, { as: token, body: decision });
    expect(byToken.status).toBe(403);
    expect(((await byToken.json()) as { error: string }).error).toContain("people, not API tokens");
    expect(
      (
        await w.h.req("POST", `/v1/releases/${id}/approvals`, {
          as: w.priya,
          body: { ...decision, manifestHash: "0".repeat(64) },
        })
      ).status,
    ).toBe(409);
    expect(
      (await w.h.req("POST", `/v1/releases/${id}/approvals`, { as: w.priya, body: decision })).status,
    ).toBe(201);
    await w.engine.runUntilIdle();
    expect(stage(await get(), "approve-cab")).toBe("waiting");
  });

  it("takes the CAB's approval from a Slack button press, as a signal to the workflow (P8 done-when 2)", async () => {
    // An admin connects Slack and says who Meera is there.
    expect(
      (
        await w.h.req("PUT", "/v1/integrations/slack", {
          as: w.omar,
          body: { teamId: "T0ACME", channel: "C0RELEASES" },
        })
      ).status,
    ).toBe(403);
    // Slack approvals come with the Team plan.
    await w.h.t.db.update(schema.orgPlans).set({ plan: "free" });
    const free = await w.h.req("PUT", "/v1/integrations/slack", {
      as: w.admin,
      body: { teamId: "T0ACME", channel: "C0RELEASES" },
    });
    expect(free.status).toBe(403);
    expect(((await free.json()) as { code: string }).code).toBe("plan_required");
    await w.h.t.db.update(schema.orgPlans).set({ plan: "team" });
    expect(
      (
        await w.h.req("PUT", "/v1/integrations/slack", {
          as: w.admin,
          body: { teamId: "T0ACME", channel: "C0RELEASES" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await w.h.req("PUT", "/v1/integrations/slack/people/U0MEERA", {
          as: w.admin,
          body: { userId: w.ids.meera },
        })
      ).status,
    ).toBe(200);
    const d = await get();
    const value = JSON.stringify({ w: w.ws, r: id, s: "approve-cab", d: "approve", h: d.manifestHash });
    const send = (p: ReturnType<typeof slackPress>) =>
      w.h.app.request("/v1/integrations/slack/interactions", {
        method: "POST",
        headers: p.headers,
        body: p.body,
      });

    // Unsigned, forged or stale requests are refused before anything is read.
    const press = slackPress(value);
    expect(
      (await send({ ...press, headers: { ...press.headers, "x-slack-signature": "v0=00" } })).status,
    ).toBe(401);
    expect(
      (await send(slackPress(value, "U0MEERA", "T0ACME", Math.floor(Date.now() / 1000) - 3600))).status,
    ).toBe(401);
    // Signed, but by someone nobody linked: no decision.
    const stranger = await send(slackPress(value, "U0STRANGER"));
    expect(stranger.status).toBe(200);
    expect(((await stranger.json()) as { text: string }).text).toContain("isn't linked");

    const res = await send(press);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      response_type: "ephemeral",
      replace_original: false,
      text: "Approved by Meera Iyer, from Slack.",
    });
    // The decision is in the workflow's history as a signal before any worker has run.
    const history = await w.engine.history({ workspaceId: w.ws, id: `release:${id}` });
    const signals = history.filter((e) => e.type === "signal") as Array<{
      name: string;
      payload: { stageId: string; actor: string };
    }>;
    expect(signals.map((s) => `${s.name}:${s.payload.stageId}:${s.payload.actor}`)).toEqual([
      `approve:approve-qa:${w.ids.priya}`,
      `approve:approve-cab:${w.ids.meera}`,
    ]);
    await w.engine.runUntilIdle();
    const after = await get();
    expect(stage(after, "approve-cab")).toBe("passed");
    expect(stage(after, "window-K4P")).toBe("waiting");
    expect(after.approvals.map((a) => `${a.stageId}:${a.actor}:${a.role}:${a.via}`)).toEqual([
      "approve-qa:Priya Nair:qa:ui",
      "approve-cab:Meera Iyer:cab:slack",
    ]);
  });

  it("deploys now on a release manager's word, keeps evidence, and rolls back", async () => {
    expect(
      (
        await w.h.req("POST", `/v1/releases/${id}/deploy`, {
          as: w.meera,
          body: { justification: "Stores need the campaign tonight" },
        })
      ).status,
    ).toBe(403);
    expect(
      (await w.h.req("POST", `/v1/releases/${id}/deploy`, { as: w.admin, body: { justification: "short" } }))
        .status,
    ).toBe(400);
    expect(
      (
        await w.h.req("POST", `/v1/releases/${id}/deploy`, {
          as: w.admin,
          body: { justification: "Stores need the campaign before the weekend" },
        })
      ).status,
    ).toBe(201);
    await w.engine.runUntilIdle();
    const d = await get();
    expect(d.status).toBe("done");
    expect(stage(d, "window-K4P")).toBe("overridden");
    expect(
      (
        await w.h.req("POST", `/v1/releases/${id}/deploy`, {
          as: w.admin,
          body: { justification: "Stores need the campaign before the weekend" },
        })
      ).status,
    ).toBe(409);

    const e = await w.h.req("GET", `/v1/releases/${id}/evidence`, { as: w.omar });
    expect(e.status).toBe(200);
    expect(e.headers.get("content-disposition")).toContain(`release-${id}-evidence.json`);
    const evidence = (await e.json()) as {
      manifestHash: string;
      overrides: Array<{ justification: string }>;
      deployments: unknown[];
    };
    expect(evidence.manifestHash).toBe(d.manifestHash);
    expect(evidence.overrides).toEqual([
      expect.objectContaining({ justification: "Stores need the campaign before the weekend" }),
    ]);
    expect(evidence.deployments).toHaveLength(6);
    expect(await retrofits()).toHaveLength(1);
    expect((await retrofits())[0]?.stages.sort()).toEqual(["K4P", "K4Q"]);

    const rb = await w.h.req("POST", `/v1/releases/${id}/rollback`, {
      as: w.admin,
      body: { reason: "Pricing errors in the stores" },
    });
    expect(rb.status).toBe(202);
    expect(await rb.json()).toEqual({ via: "workflow" });
    await w.engine.runUntilIdle();
    expect((await get()).status).toBe("rolled_back");
    expect(await retrofits()).toEqual([]);
  });
});

describe("calendar, autopilot and approval links", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("books windows and freezes with the right to, and lists them", async () => {
    expect(
      ((await (await w.h.req("GET", "/v1/calendar", { as: w.omar })).json()) as { defaults: boolean })
        .defaults,
    ).toBe(true);
    const window = {
      name: "Friday evening",
      systems: ["K4P"],
      days: [5],
      start: "19:00",
      durationMinutes: 60,
      timeZone: "Europe/Berlin",
    };
    expect((await w.h.req("POST", "/v1/calendar/windows", { as: w.omar, body: window })).status).toBe(403);
    expect(
      (
        await w.h.req("POST", "/v1/calendar/windows", {
          as: w.admin,
          body: { ...window, timeZone: "Nowhere/Land" },
        })
      ).status,
    ).toBe(400);
    const made = await w.h.req("POST", "/v1/calendar/windows", { as: w.admin, body: window });
    expect(made.status).toBe(201);
    const freeze = await w.h.req("POST", "/v1/calendar/freezes", {
      as: w.admin,
      body: { startsAt: "2026-12-24T00:00:00Z", endsAt: "2026-12-27T00:00:00Z", reason: "Holidays" },
    });
    expect(freeze.status).toBe(201);
    const cal = (await (await w.h.req("GET", "/v1/calendar", { as: w.omar })).json()) as {
      defaults: boolean;
      windows: unknown[];
      freezes: unknown[];
    };
    expect(cal).toMatchObject({
      defaults: false,
      windows: [expect.objectContaining({ name: "Friday evening", createdBy: "Lena Brandt" })],
      freezes: [expect.objectContaining({ reason: "Holidays" })],
    });
    const { id } = (await made.json()) as { id: string };
    expect((await w.h.req("DELETE", `/v1/calendar/windows/${id}`, { as: w.admin })).status).toBe(200);
    expect((await w.h.req("DELETE", `/v1/calendar/windows/${id}`, { as: w.admin })).status).toBe(404);
  });

  it("proposes the next window's bundle and turns the pick into a release", async () => {
    const got = await w.h.req("GET", "/v1/releases/proposal", { as: w.omar });
    // The sample landscape simulates in milliseconds, well within the wait before a 202.
    expect(got.status).toBe(200);
    const p = (await got.json()) as {
      status: string;
      items: Array<{ ref: string }>;
      more: number;
      window: { opensAt: string };
    };
    expect(p).toMatchObject({ status: "ready", more: 0 });
    expect(p.items.map((i) => i.ref)).toEqual(["K4DK900224", "K4DK900231", "K4DK900240"]);
    expect(
      (await w.h.req("POST", "/v1/releases/proposal/accept", { as: w.omar, body: { refs: ["K4DK900240"] } }))
        .status,
    ).toBe(403);
    const res = await w.h.req("POST", "/v1/releases/proposal/accept", {
      as: w.admin,
      body: { refs: ["K4DK900240"] },
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const d = (await (await w.h.req("GET", `/v1/releases/${id}`, { as: w.admin })).json()) as {
      via: string;
      plannedFor: string;
    };
    expect(d).toMatchObject({ via: "autopilot", plannedFor: p.window.opensAt });
  });

  it("opens a signed approval link for its approver, who can decide there", async () => {
    const res = await w.h.req("POST", "/v1/releases", {
      as: w.admin,
      body: {
        name: "Order sync",
        kind: "urgent",
        items: [{ kind: "cpi_package", ref: "com.kestrel.orders", version: "1.4.2" }],
      },
    });
    const { id } = (await res.json()) as { id: string };
    await w.engine.runUntilIdle();
    const d = (await (await w.h.req("GET", `/v1/releases/${id}`, { as: w.admin })).json()) as Detail;
    const token = signLink(KEY, {
      w: w.ws,
      r: id,
      s: "approve-cab",
      h: d.manifestHash,
      e: Math.floor(T0 / 1000) + 86_400,
    });
    const view = async (as: Session) =>
      (await (await w.h.req("GET", `/v1/approval-links/${token}`, { as })).json()) as {
        canDecide: boolean;
        current: boolean;
        stage: { id: string };
      };
    expect(await view(w.meera)).toMatchObject({
      canDecide: true,
      current: true,
      stage: { id: "approve-cab" },
    });
    expect(await view(w.priya)).toMatchObject({ canDecide: false });
    expect((await w.h.req("GET", `/v1/approval-links/${token}`)).status).toBe(401);
    const forged = `${token.split(".")[0]}.${"A".repeat(43)}`;
    expect((await w.h.req("GET", `/v1/approval-links/${forged}`, { as: w.meera })).status).toBe(400);
    expect(
      (await w.h.req("POST", `/v1/approval-links/${token}`, { as: w.priya, body: { decision: "approve" } }))
        .status,
    ).toBe(403);
    expect(
      (
        await w.h.req("POST", `/v1/approval-links/${token}`, {
          as: w.meera,
          body: { decision: "approve", comment: "From my phone" },
        })
      ).status,
    ).toBe(201);
    await w.engine.runUntilIdle();
    const after = (await (await w.h.req("GET", `/v1/releases/${id}`, { as: w.admin })).json()) as Detail;
    expect(after.approvals).toEqual([
      expect.objectContaining({ stageId: "approve-cab", actor: "Meera Iyer", via: "phone" }),
    ]);
    // The link's stage is decided: it can't be used again.
    expect(await view(w.meera)).toMatchObject({ canDecide: false });
  });

  it("documents the new routes in the OpenAPI document", async () => {
    const doc = (await (await w.h.req("GET", "/openapi.json")).json()) as { paths: Record<string, unknown> };
    for (const path of [
      "/v1/releases",
      "/v1/releases/{id}",
      "/v1/releases/{id}/approvals",
      "/v1/releases/{id}/rollback",
      "/v1/releases/{id}/evidence",
      "/v1/releases/proposal",
      "/v1/approvals",
      "/v1/calendar",
      "/v1/calendar/windows",
      "/v1/integrations/{kind}",
      "/v1/approval-links/{token}",
    ])
      expect(Object.keys(doc.paths)).toContain(path);
    const proposal = doc.paths["/v1/releases/proposal"] as { get: { responses: Record<string, unknown> } };
    expect(Object.keys(proposal.get.responses)).toEqual(expect.arrayContaining(["200", "202"]));
  });
});
