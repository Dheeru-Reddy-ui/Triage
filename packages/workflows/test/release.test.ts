import { describe, expect, it } from "vitest";
import { type ActivityInfo, Engine, MemoryStore, TestClock } from "../src/engine";
import {
  type Calendar,
  checkStages,
  type DeployInput,
  defaultStages,
  type EscalateInput,
  type PolicyStageInput,
  type PolicyStageResult,
  type ReleaseInput,
  type ReleaseItem,
  type ReviewInput,
  releaseWorkflows,
  type UndeployInput,
  type UpdateInput,
  windowAt,
  zoned,
} from "../src/release";

const ws = "00000000-0000-4000-8000-000000000001";
// Thursday 17 December 2026, 15:00 in Berlin (UTC+1 in winter).
const T0 = Date.UTC(2026, 11, 17, 14, 0);
const HOUR = 3_600_000;
const NIGHTLY: Calendar = {
  windows: [
    {
      id: "prd-nightly",
      systems: ["K4P"],
      days: [0, 1, 2, 3, 4, 5, 6],
      start: "02:00",
      durationMinutes: 120,
      timeZone: "Europe/Berlin",
    },
  ],
  freezes: [],
};

const ITEMS: ReleaseItem[] = [
  { id: "i1", kind: "transport", ref: "K4DK900231" },
  { id: "i2", kind: "transport", ref: "K4DK900232" },
  { id: "i3", kind: "transport", ref: "K4DK900240" },
];

function harness(
  o: {
    kind?: "normal" | "urgent";
    items?: ReleaseItem[];
    calendar?: Calendar;
    gate?: Record<string, "PASS" | "WARN" | "BLOCK">;
    failDeploy?: (ref: string, system: string) => boolean;
    failVerify?: string;
    /** The release policy: adds the policy stage before production. */
    policy?: (i: PolicyStageInput, at: number) => PolicyStageResult;
  } = {},
) {
  const kind = o.kind ?? "normal";
  const items = o.items ?? ITEMS;
  const calendar = o.calendar ?? NIGHTLY;
  const clock = new TestClock(T0);
  const stages = new Map<string, { status: string; detail?: Record<string, unknown> | undefined }>();
  const s = {
    status: "",
    statuses: [] as string[],
    deploys: [] as Array<{
      key: string;
      kind: string;
      ref: string;
      system: string;
      at: number;
      ok: boolean;
      attempt: number;
    }>,
    undeploys: [] as Array<{ key: string; ref: string; system: string }>,
    requested: [] as Array<{ stageId: string; role: string; dueAt: number }>,
    accepted: [] as string[],
    escalations: [] as Array<EscalateInput & { at: number }>,
    delegated: [] as Array<{ stageId: string; to: string }>,
    reviews: [] as string[],
    policy: [] as Array<PolicyStageInput & { at: number; after: string[] }>,
  };
  const deploy = async (i: DeployInput, info: ActivityInfo) => {
    const fail = o.failDeploy?.(i.item.ref, i.system) ?? false;
    s.deploys.push({
      key: info.key,
      kind: i.item.kind,
      ref: i.item.ref,
      system: i.system,
      at: info.now,
      ok: !fail,
      attempt: info.attempt,
    });
    return {
      ok: !fail,
      rc: fail ? 8 : 4,
      deploymentId: `${i.system}/${i.item.ref}`,
      message: fail ? "RC 8: ZCL_ORDER_PRICING has a syntax error" : "imported",
    };
  };
  const undeploy = async (i: UndeployInput, info: ActivityInfo) => {
    s.undeploys.push({ key: info.key, ref: i.item.ref, system: i.system });
    return { ok: true };
  };
  const activities = {
    "release.update": async (i: UpdateInput) => {
      if (i.stage) stages.set(i.stage.id, { status: i.stage.status, detail: i.stage.detail });
      if (i.status) {
        s.status = i.status;
        s.statuses.push(i.status);
      }
      return null;
    },
    "release.validate": async () => ({ ok: true, problems: [] }),
    "release.review": async (i: ReviewInput) => {
      s.reviews.push(i.transport);
      return {
        itemId: i.itemId,
        transport: i.transport,
        decision: o.gate?.[i.transport] ?? "PASS",
        findings: 0,
      };
    },
    "release.plan": async () => ({ ok: true, order: items.map((i) => i.id), problems: [] }),
    "release.simulate": async () => ({ ok: true, maxRc: 4, problems: [] }),
    "release.requestApproval": async (i: { stageId: string; role: string; dueAt: number }) => {
      s.requested.push({ stageId: i.stageId, role: i.role, dueAt: i.dueAt });
      return null;
    },
    "release.acceptApproval": async (i: { approvalId: string }) => {
      s.accepted.push(i.approvalId);
      return null;
    },
    "release.escalate": async (i: EscalateInput) => {
      s.escalations.push({ ...i, at: clock.now() });
      return null;
    },
    "release.delegate": async (i: { stageId: string; to: string }) => {
      s.delegated.push({ stageId: i.stageId, to: i.to });
      return null;
    },
    "release.window": async (i: { system: string }, info: ActivityInfo) =>
      windowAt(calendar, i.system, info.now),
    "release.policy": async (i: PolicyStageInput, info: ActivityInfo) => {
      s.policy.push({ ...i, at: info.now, after: [...s.accepted] });
      return o.policy ? o.policy(i, info.now) : { allow: false, deny: [], warn: [] };
    },
    "release.verify": async (i: { system: string }) =>
      i.system === o.failVerify
        ? { ok: false, problems: ["smoke test: /sap/opu/odata/ORDERS returns 500"] }
        : { ok: true, problems: [] },
    "deploy.transport": deploy,
    "deploy.cpi_package": deploy,
    "deploy.mta_archive": deploy,
    "undeploy.transport": undeploy,
    "undeploy.cpi_package": undeploy,
    "undeploy.mta_archive": undeploy,
  };
  const engine = new Engine({ store: new MemoryStore(), clock, workflows: releaseWorkflows, activities });
  const ref = { workspaceId: ws, id: "release:rel-1" };
  const input: ReleaseInput = {
    releaseId: "rel-1",
    name: "December release",
    kind,
    items,
    stages: defaultStages(kind, { test: "K4Q", production: "K4P" }, { policy: o.policy !== undefined }),
    manifestHash: "manifest-1",
  };
  const settle = () => engine.runUntilIdle();
  return {
    ...s,
    s,
    clock,
    engine,
    ref,
    stages,
    stage: (id: string) => stages.get(id)?.status,
    start: async () => {
      await engine.start(ref, "release", input);
      await settle();
    },
    settle,
    approve: async (
      stageId: string,
      decision: "approve" | "reject" = "approve",
      manifestHash = "manifest-1",
    ) => {
      await engine.signal(ref, "approve", {
        stageId,
        approvalId: `ap-${stageId}`,
        decision,
        actor: "u",
        manifestHash,
      });
      await settle();
    },
    signal: async (name: string, payload: unknown) => {
      await engine.signal(ref, name, payload);
      await settle();
    },
    result: async () =>
      (await engine.get(ref))?.result as
        | { status: string; deployed: string[]; rolledBack: string[] }
        | undefined,
  };
}

describe("the release workflow", () => {
  it("imports into production at 02:00, when the change window opens (time skipped)", async () => {
    const h = harness();
    await h.start();
    // Review, plan and QAS ran; QA's sign-off is next.
    expect(h.reviews.sort()).toEqual(["K4DK900231", "K4DK900232", "K4DK900240"]);
    expect(h.s.deploys.map((d) => `${d.system} ${d.ref}`)).toEqual([
      "K4Q K4DK900231",
      "K4Q K4DK900232",
      "K4Q K4DK900240",
    ]);
    expect(h.stage("approve-qa")).toBe("waiting");
    await h.approve("approve-qa");
    await h.approve("approve-cab");
    expect(h.stage("window-K4P")).toBe("waiting");
    expect(h.s.status).toBe("waiting");
    const opensAt = h.stages.get("window-K4P")?.detail?.opensAt as number;
    expect(opensAt).toBe(Date.UTC(2026, 11, 18, 1, 0));

    // A minute before the window: nothing moves.
    h.clock.set(opensAt - 60_000);
    await h.settle();
    expect(h.s.deploys.filter((d) => d.system === "K4P")).toEqual([]);

    h.clock.set(opensAt);
    await h.settle();
    const prd = h.s.deploys.filter((d) => d.system === "K4P");
    expect(prd.map((d) => d.ref)).toEqual(["K4DK900231", "K4DK900232", "K4DK900240"]);
    for (const d of prd) expect(zoned(d.at, "Europe/Berlin")).toMatchObject({ d: 18, h: 2, min: 0 });
    expect(prd.map((d) => d.key)).toEqual(["rel-1:K4P:i1", "rel-1:K4P:i2", "rel-1:K4P:i3"]);
    expect(h.stage("verify-K4P")).toBe("passed");
    expect((await h.result())?.status).toBe("done");
    expect(h.s.accepted).toEqual(["ap-approve-qa", "ap-approve-cab"]);
  });

  it("stops when the CAB rejects, before anything reaches production", async () => {
    const h = harness();
    await h.start();
    await h.approve("approve-qa");
    await h.approve("approve-cab", "reject");
    expect((await h.result())?.status).toBe("rejected");
    expect(h.s.deploys.filter((d) => d.system === "K4P")).toEqual([]);
  });

  it("counts an approval only for the manifest its approver saw", async () => {
    const h = harness();
    await h.start();
    await h.approve("approve-qa", "approve", "an-older-manifest");
    expect(h.stage("approve-qa")).toBe("waiting");
    await h.approve("approve-qa");
    expect(h.stage("approve-qa")).toBe("passed");
  });

  it("escalates when an approval passes its SLA, and lets the approver delegate", async () => {
    const h = harness();
    await h.start();
    expect(h.s.requested[0]).toEqual({ stageId: "approve-qa", role: "qa", dueAt: T0 + 24 * HOUR });
    h.clock.advance(24 * HOUR);
    await h.settle();
    expect(h.s.escalations).toEqual([
      {
        releaseId: "rel-1",
        stageId: "approve-qa",
        escalateTo: "release_manager",
        level: 1,
        at: T0 + 24 * HOUR,
      },
    ]);
    expect(h.stages.get("approve-qa")?.detail).toMatchObject({ escalated: 1, dueAt: T0 + 48 * HOUR });
    await h.signal("delegate", { stageId: "approve-qa", to: "user-ana", actor: "user-sara" });
    expect(h.s.delegated).toEqual([{ stageId: "approve-qa", to: "user-ana" }]);
    h.clock.advance(24 * HOUR);
    await h.settle();
    expect(h.s.escalations.map((e) => e.level)).toEqual([1, 2]);
    await h.approve("approve-qa");
    expect(h.stage("approve-qa")).toBe("passed");
    expect(h.stage("approve-cab")).toBe("waiting");
  });

  it("waits out a freeze booked while the release waited for its window", async () => {
    const calendar: Calendar = { windows: NIGHTLY.windows, freezes: [] };
    const h = harness({ calendar });
    await h.start();
    await h.approve("approve-qa");
    await h.approve("approve-cab");
    const opensAt = h.stages.get("window-K4P")?.detail?.opensAt as number;
    // Year-end freeze, booked after the release started waiting.
    calendar.freezes.push({
      id: "f1",
      systems: [],
      startsAt: Date.UTC(2026, 11, 18, 0, 0),
      endsAt: Date.UTC(2027, 0, 4, 0, 0),
      reason: "Year-end close",
    });
    h.clock.set(opensAt);
    await h.settle();
    expect(h.s.deploys.filter((d) => d.system === "K4P")).toEqual([]);
    expect(h.stages.get("window-K4P")?.detail).toMatchObject({
      opensAt: Date.UTC(2027, 0, 4, 1, 0),
      freeze: { reason: "Year-end close", until: Date.UTC(2027, 0, 4, 0, 0) },
    });
    h.clock.set(Date.UTC(2027, 0, 4, 1, 0));
    await h.settle();
    expect(h.s.deploys.filter((d) => d.system === "K4P")).toHaveLength(3);
    expect((await h.result())?.status).toBe("done");
  });

  it("takes an earlier window booked while it waits, once told the calendar changed", async () => {
    const calendar: Calendar = { windows: [...NIGHTLY.windows], freezes: [] };
    const h = harness({ calendar });
    await h.start();
    await h.approve("approve-qa");
    await h.approve("approve-cab");
    expect(h.stages.get("window-K4P")?.detail?.opensAt).toBe(Date.UTC(2026, 11, 18, 1, 0));
    // An extra window this evening, 19:00 to 20:00 Berlin.
    calendar.windows.push({
      id: "evening",
      systems: ["K4P"],
      days: [4],
      start: "19:00",
      durationMinutes: 60,
      timeZone: "Europe/Berlin",
    });
    await h.signal("calendar", { at: T0 });
    expect(h.stages.get("window-K4P")?.detail?.opensAt).toBe(Date.UTC(2026, 11, 17, 18, 0));
    h.clock.set(Date.UTC(2026, 11, 17, 18, 0));
    await h.settle();
    const prd = h.s.deploys.filter((d) => d.system === "K4P");
    expect(prd).toHaveLength(3);
    for (const d of prd) expect(zoned(d.at, "Europe/Berlin")).toMatchObject({ d: 17, h: 19, min: 0 });
    expect((await h.result())?.status).toBe("done");
  });

  it("lets a release manager deploy now, outside the window", async () => {
    const h = harness();
    await h.start();
    await h.approve("approve-qa");
    await h.approve("approve-cab");
    await h.signal("override", { stageId: "window-K4P", overrideId: "ov-1", actor: "meera" });
    expect(h.stage("window-K4P")).toBe("overridden");
    expect(h.s.deploys.filter((d) => d.system === "K4P").every((d) => d.at === T0)).toBe(true);
    expect((await h.result())?.status).toBe("done");
  });

  it("undoes the deploys before a failed one, newest first (the rollback saga)", async () => {
    const h = harness({ failDeploy: (ref, system) => ref === "K4DK900240" && system === "K4P" });
    await h.start();
    await h.approve("approve-qa");
    await h.approve("approve-cab");
    await h.signal("override", { stageId: "window-K4P", overrideId: "ov-1", actor: "meera" });
    expect(h.s.undeploys).toEqual([
      { key: "rel-1:K4P:i2:undo", ref: "K4DK900232", system: "K4P" },
      { key: "rel-1:K4P:i1:undo", ref: "K4DK900231", system: "K4P" },
    ]);
    expect(h.stage("deploy-K4P")).toBe("rolled_back");
    const r = await h.result();
    expect(r?.status).toBe("rolled_back");
    // QAS keeps the release; production is back where it was.
    expect(r?.deployed).toEqual(["K4Q/K4DK900231", "K4Q/K4DK900232", "K4Q/K4DK900240"]);
  });

  it("rolls a system back when its post-deploy checks fail", async () => {
    const h = harness({ failVerify: "K4Q" });
    await h.start();
    expect(h.s.undeploys.map((u) => u.ref)).toEqual(["K4DK900240", "K4DK900232", "K4DK900231"]);
    expect(h.stage("verify-K4Q")).toBe("rolled_back");
    expect((await h.result())?.status).toBe("rolled_back");
  });

  it("holds a release the gate blocks until a release manager overrides it", async () => {
    const h = harness({ gate: { K4DK900232: "BLOCK" } });
    await h.start();
    expect(h.stage("review")).toBe("blocked");
    expect(h.s.status).toBe("blocked");
    expect(h.stages.get("review")?.detail?.blocking).toEqual(["K4DK900232"]);
    expect(h.s.deploys).toEqual([]);
    await h.signal("override", { stageId: "review", overrideId: "ov-2", actor: "meera" });
    expect(h.stage("review")).toBe("overridden");
    expect(h.s.deploys.filter((d) => d.system === "K4Q")).toHaveLength(3);
  });

  describe("with the release policy", () => {
    const sod = {
      control: "sod",
      rule: "author",
      message: "Meera wrote K4DK900231, so can't deploy this release",
      subject: "K4DK900231",
    };
    const waits = { control: "freeze", rule: "waits", message: "K4P is frozen until 5 January" };

    it("asks it once the approvals are in, before the window, and goes on when it allows", async () => {
      const h = harness({ policy: () => ({ allow: true, deny: [], warn: [waits], decisionId: "pd-1" }) });
      await h.start();
      await h.approve("approve-qa");
      expect(h.s.policy).toEqual([]);
      await h.approve("approve-cab");
      expect(h.s.policy).toEqual([
        expect.objectContaining({
          releaseId: "rel-1",
          stageId: "policy-K4P",
          system: "K4P",
          after: ["ap-approve-qa", "ap-approve-cab"],
        }),
      ]);
      expect(h.stage("policy-K4P")).toBe("passed");
      expect(h.stages.get("policy-K4P")?.detail).toMatchObject({
        decisionId: "pd-1",
        warn: [waits],
        problems: [],
      });
      h.clock.set(Date.UTC(2026, 11, 18, 1, 0));
      await h.settle();
      expect(h.s.deploys.filter((d) => d.system === "K4P")).toHaveLength(3);
    });

    it("holds the release on a denial until someone overrides it, and deploys nothing meanwhile", async () => {
      const h = harness({ policy: () => ({ allow: false, deny: [sod], warn: [], decisionId: "pd-2" }) });
      await h.start();
      await h.approve("approve-qa");
      await h.approve("approve-cab");
      expect(h.stage("policy-K4P")).toBe("blocked");
      expect(h.s.status).toBe("blocked");
      expect(h.stages.get("policy-K4P")?.detail).toMatchObject({
        decisionId: "pd-2",
        deny: [sod],
        problems: [sod.message],
      });
      h.clock.set(Date.UTC(2026, 11, 18, 1, 0));
      await h.settle();
      expect(h.s.deploys.filter((d) => d.system === "K4P")).toEqual([]);
      await h.signal("override", { stageId: "policy-K4P", overrideId: "ov-9", actor: "kiran" });
      expect(h.stage("policy-K4P")).toBe("overridden");
      expect(h.stage("window-K4P")).toBe("passed");
      expect(h.s.deploys.filter((d) => d.system === "K4P")).toHaveLength(3);
    });

    it("decides an urgent fix after its one approval, right before production", async () => {
      const h = harness({ kind: "urgent", policy: () => ({ allow: true, deny: [], warn: [] }) });
      await h.start();
      expect(h.s.policy).toEqual([]);
      await h.approve("approve-cab");
      expect(h.s.policy.map((p) => p.stageId)).toEqual(["policy-K4P"]);
      expect(h.s.deploys.filter((d) => d.system === "K4P")).toHaveLength(3);
    });

    it("is placed before production by the templates, and refused after a deploy", () => {
      const ids = (k: "normal" | "urgent") =>
        defaultStages(k, { test: "K4Q", production: "K4P" }, { policy: true }).map((x) => x.id);
      expect(ids("normal").slice(-5)).toEqual([
        "simulate-K4P",
        "policy-K4P",
        "window-K4P",
        "deploy-K4P",
        "verify-K4P",
      ]);
      expect(ids("urgent").slice(-4)).toEqual(["policy-K4P", "deploy-K4P", "verify-K4P", "post-review"]);
      expect(
        defaultStages("normal", { test: "K4Q", production: "K4P" }).some((x) => x.kind === "policy"),
      ).toBe(false);
      expect(
        checkStages([
          { id: "deploy-K4P", kind: "deploy", system: "K4P" },
          { id: "policy-K4P", kind: "policy", system: "K4P" },
        ]),
      ).toEqual(["policy-K4P decides on K4P after the release is deployed there"]);
    });
  });

  it("deploys each kind of item with its own activity", async () => {
    const items: ReleaseItem[] = [
      { id: "a", kind: "transport", ref: "K4DK900231" },
      { id: "b", kind: "cpi_package", ref: "com.kestrel.orders", version: "1.4.2" },
      { id: "c", kind: "mta_archive", ref: "kestrel-portal", version: "2.3.0" },
    ];
    const h = harness({ items });
    await h.start();
    expect(h.s.deploys.map((d) => `${d.kind} ${d.ref}`)).toEqual([
      "transport K4DK900231",
      "cpi_package com.kestrel.orders",
      "mta_archive kestrel-portal",
    ]);
    // Only the transport is reviewed by the gate.
    expect(h.reviews).toEqual(["K4DK900231"]);
  });

  it("can be cancelled while it waits for an approval", async () => {
    const h = harness();
    await h.start();
    await h.signal("cancel", { actor: "meera", reason: "Moved to January" });
    expect((await h.result())?.status).toBe("cancelled");
  });

  describe("an urgent fix", () => {
    it("takes one approval, skips the window and needs the CAB's review within 24 hours", async () => {
      const h = harness({ kind: "urgent" });
      await h.start();
      expect(h.s.requested[0]).toEqual({ stageId: "approve-cab", role: "cab", dueAt: T0 + 2 * HOUR });
      // Nobody approves for two hours: the admin hears of it.
      h.clock.advance(2 * HOUR);
      await h.settle();
      expect(h.s.escalations[0]).toMatchObject({ stageId: "approve-cab", escalateTo: "admin", level: 1 });
      await h.approve("approve-cab");
      // Straight to production: no window, no QAS.
      const prd = h.s.deploys.filter((d) => d.system === "K4P");
      expect(prd).toHaveLength(3);
      expect(prd.every((d) => d.at === T0 + 2 * HOUR)).toBe(true);
      expect(h.s.status).toBe("deployed");
      expect(h.stage("post-review")).toBe("waiting");
      // The review is late: escalated after 24 hours, and again each day it stays late.
      h.clock.advance(24 * HOUR);
      await h.settle();
      expect(h.s.escalations.filter((e) => e.stageId === "post-review").map((e) => e.level)).toEqual([1]);
      await h.approve("post-review");
      expect(h.stage("post-review")).toBe("passed");
      expect((await h.result())?.status).toBe("done");
    });

    it("can still be rolled back while its review is pending", async () => {
      const h = harness({ kind: "urgent" });
      await h.start();
      await h.approve("approve-cab");
      await h.signal("rollback", { actor: "meera", reason: "Pricing errors in production" });
      expect(h.s.undeploys.map((u) => u.ref)).toEqual(["K4DK900240", "K4DK900232", "K4DK900231"]);
      expect((await h.result())?.status).toBe("rolled_back");
    });
  });
});
