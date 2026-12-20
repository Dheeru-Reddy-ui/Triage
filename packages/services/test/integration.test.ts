/**
 * Integration Suite and BTP governance (plan P11, M6) on a migrated database: the parameter manager,
 * business changes, and a release that ships the hero's iFlow package and MTA. The package is reviewed
 * with the stage's values, backed up before each deploy and restored from that backup on rollback.
 */
import { LandscapeIndex } from "@triage/core";
import { schema, verifyAudit, withWorkspace } from "@triage/db";
import { demoLandscape, INTEGRATION_CHANGE, MTA_CHANGE } from "@triage/evals/demo";
import { Engine, TestClock } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Actor,
  artifactHistory,
  businessChangeOf,
  businessChangeReadiness,
  businessChanges,
  createRelease,
  decide,
  getRelease,
  iflowView,
  integrationArtifacts,
  integrationGate,
  linkKey,
  PgWorkflowStore,
  packageDiff,
  parameterValues,
  type ReleaseContext,
  releaseActivities,
  rollbackRelease,
  setParameter,
  withParameters,
} from "../src/index";
import { type TestPlatform, testPlatform } from "../src/testing";

const idx = new LandscapeIndex(demoLandscape());
const L = idx.landscape;
const T0 = Date.UTC(2026, 11, 17, 14, 0);
const KEY = linkKey("test-only-auth-secret-0123456789abcdef");
const IFLOW = "Pricing_Replication";
const PRD_ENDPOINT = "https://pricing.kestrel.internal/api/prices";

interface World {
  t: TestPlatform;
  engine: Engine;
  c: ReleaseContext;
  ws: string;
  other: string;
  rm: Actor;
  cab: Actor;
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
  return {
    t,
    engine,
    c,
    ws: workspaceId,
    other,
    rm: { type: "user", id: s.userId, name: "Lena Brandt", role: "release_manager" },
    cab: { type: "user", id: "user-cab", name: "Meera Iyer", role: "cab" },
  };
}

/** The fix of the demo's 1:15 beat: PRD's own endpoint, payload logging off. */
async function fixPrd(w: World, ws = w.ws) {
  await setParameter(w.t.db, ws, w.rm, L, {
    iflow: IFLOW,
    system: "K4P",
    key: "PricingEndpoint",
    value: PRD_ENDPOINT,
  });
  await setParameter(w.t.db, ws, w.rm, L, {
    iflow: IFLOW,
    system: "K4P",
    key: "EnablePayloadLogging",
    value: "false",
  });
}

const brief = (g: { decision: string; findings: Array<{ severity: string; rule?: string | undefined }> }) => [
  g.decision,
  ...g.findings.filter((f) => f.severity !== "INFO").map((f) => `${f.severity} ${f.rule}`),
];

describe("the integration artifacts of the demo landscape", () => {
  it("lists the iFlow, the MTA and the OData contracts with what each stage runs", () => {
    const list = integrationArtifacts(L);
    expect(list.map((a) => `${a.key}:${a.package ?? "-"}`)).toEqual([
      "IFLW:Pricing_Replication:com.kestrel.pricing",
      "MTAR:kestrel.pricing:kestrel.pricing",
      "EDMX:PricingService:-",
      "EDMX:ZKST_PRICE_SRV:-",
    ]);
    const iflow = list[0];
    expect(iflow?.stages.map((s) => `${s.system}:${s.version}`)).toEqual([
      "K4D:2.0.3",
      "K4Q:2.0.3",
      "K4P:2.0.3",
    ]);
    expect(iflow?.changes).toEqual([
      expect.objectContaining({ id: INTEGRATION_CHANGE, version: "2.1.0", ticket: "SD-1057", v: 2 }),
    ]);
  });

  it("shows each stage's values, where they come from, what is wrong and what drifted", () => {
    const v = iflowView(L, [], IFLOW, "K4P");
    expect([v.version, v.change?.id, v.v]).toEqual(["2.1.0", INTEGRATION_CHANGE, 2]);
    const endpoint = v.parameters.find((p) => p.name === "PricingEndpoint");
    expect(endpoint).toMatchObject({ kind: "endpoint", usedIn: ["adapter:MessageFlow_2"] });
    expect(endpoint?.cells.map((c) => `${c.system}:${c.source}:${c.value}`)).toEqual([
      "K4D:environment:https://pricing-dev.kestrel.internal/api/prices",
      "K4Q:environment:https://pricing-qa.kestrel.internal/api/prices",
      "K4P:environment:https://pricing-qa.kestrel.internal/api/prices",
    ]);
    expect(v.parameters.find((p) => p.name === "PricingCredential")?.kind).toBe("credential");
    expect(v.drift).toContainEqual(
      expect.objectContaining({
        name: "PricingEndpoint",
        kind: "same_endpoint",
        environment: "K4P",
        other: "K4Q",
      }),
    );
    const receiver = v.adapters.find((a) => a.id === "MessageFlow_2");
    expect(receiver).toMatchObject({ type: "HTTP", direction: "receiver", address: "{{PricingEndpoint}}" });
    expect(receiver?.endpoints.find((e) => e.system === "K4P")?.value).toBe(
      "https://pricing-qa.kestrel.internal/api/prices",
    );
    // What the change does to what PRD runs: version 2 changes no adapter, step or script, only the
    // values PRD gets (the parameter manager's).
    expect(v.diff).toEqual({ system: "K4P", from: 1, to: 2, changes: [] });
    expect(packageDiff(L, "com.kestrel.pricing", "2.0.3", "2.1.0")).toEqual([
      { key: "IFLW:Pricing_Replication", changes: [] },
    ]);
    expect(v.parameters.find((p) => p.name === "EnablePayloadLogging")?.kind).toBe("flag");
  });
});

describe("the parameter manager", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  }, 60_000);

  it("refuses a secret, a malformed value and what the iFlow doesn't have", async () => {
    const set = (key: string, value: string, system = "K4P", iflow = IFLOW) =>
      setParameter(w.t.db, w.ws, w.rm, L, { iflow, system, key, value });
    await expect(set("PricingCredential", "hunter2 is the password")).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining("never the secret itself"),
    });
    await expect(set("PricingEndpoint", "pricing.kestrel.internal")).rejects.toMatchObject({ status: 400 });
    await expect(set("EnablePayloadLogging", "maybe")).rejects.toMatchObject({ status: 400 });
    await expect(set("NoSuchParameter", "x")).rejects.toMatchObject({ status: 404 });
    await expect(set("PricingEndpoint", PRD_ENDPOINT, "K4X")).rejects.toMatchObject({ status: 404 });
    await expect(set("PricingEndpoint", PRD_ENDPOINT, "K4P", "NoSuchFlow")).rejects.toMatchObject({
      status: 404,
    });
    expect(await parameterValues(w.t.db, w.ws)).toEqual([]);
  });

  it("fixes PRD's values: the iFlow passes for K4P in this workspace, and only here", async () => {
    const req = { change: INTEGRATION_CHANGE, target: "K4P" };
    expect(brief(await integrationGate(w.t.db, w.ws, L, req))).toEqual([
      "BLOCK",
      "BLOCK non_production_endpoint",
      "BLOCK payload_logging",
    ]);
    await fixPrd(w);
    expect(brief(await integrationGate(w.t.db, w.ws, L, req))).toEqual(["PASS"]);
    // Another workspace still has the tenant's values.
    expect((await integrationGate(w.t.db, w.other, L, req)).decision).toBe("BLOCK");

    const values = await parameterValues(w.t.db, w.ws, IFLOW);
    expect(values.map((r) => `${r.system}:${r.key}=${r.value}:${r.updatedByName}`)).toEqual([
      "K4P:EnablePayloadLogging=false:Lena Brandt",
      `K4P:PricingEndpoint=${PRD_ENDPOINT}:Lena Brandt`,
    ]);
    const v = iflowView(withParameters(L, values), values, IFLOW, "K4P");
    const cell = v.parameters
      .find((p) => p.name === "PricingEndpoint")
      ?.cells.find((c) => c.system === "K4P");
    expect(cell).toMatchObject({ source: "manager", value: PRD_ENDPOINT, updatedByName: "Lena Brandt" });
    expect(v.drift.filter((d) => d.kind === "same_endpoint")).toEqual([]);

    const audit = await withWorkspace(w.t.db, w.ws, (tx) =>
      tx
        .select({ action: schema.auditEvents.action, data: schema.auditEvents.data })
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.subjectId, IFLOW)),
    );
    expect(audit.map((a) => a.action)).toEqual(["integration.parameter_set", "integration.parameter_set"]);
    expect(audit[0]?.data).toMatchObject({
      system: "K4P",
      key: "PricingEndpoint",
      kind: "endpoint",
      before: null,
      after: PRD_ENDPOINT,
    });
    expect((await withWorkspace(w.t.db, w.ws, (tx) => verifyAudit(tx, w.ws))).ok).toBe(true);
  });

  it("goes back to the tenant's value when a value is cleared", async () => {
    await setParameter(w.t.db, w.ws, w.rm, L, {
      iflow: IFLOW,
      system: "K4P",
      key: "PricingEndpoint",
      value: null,
    });
    const left = await parameterValues(w.t.db, w.ws, IFLOW);
    expect(left.map((r) => r.key)).toEqual(["EnablePayloadLogging"]);
    expect(
      brief(await integrationGate(w.t.db, w.ws, L, { change: INTEGRATION_CHANGE, target: "K4P" })),
    ).toEqual(["BLOCK", "BLOCK non_production_endpoint"]);
  });
});

describe("business changes", () => {
  it("group the hero's transport, the iFlow package and the MTA of one ticket, in deploy order", () => {
    expect(businessChanges(L).map((b) => b.id)).toEqual(["SD-1057"]);
    const bc = businessChangeOf(L, INTEGRATION_CHANGE);
    expect(bc?.counts).toEqual({ transport: 1, iflow: 1, mta: 1 });
    expect(
      bc?.members.map((m) => `${m.change}:${m.item.kind}:${m.item.ref}:${m.item.version ?? ""}`),
    ).toEqual([
      "K4DK900231:transport:K4DK900231:",
      `${INTEGRATION_CHANGE}:cpi_package:com.kestrel.pricing:2.1.0`,
      `${MTA_CHANGE}:mta_archive:kestrel.pricing:1.5.0`,
    ]);
    expect(businessChangeOf(L, "K4DK900240")).toBeUndefined();
  });

  it("leave tickets of transports alone to TMS", () => {
    const [a, b] = L.transports.filter((t) => t.kind === "transport");
    if (!a || !b) throw new Error("the demo has transports");
    const shared = {
      ...L,
      transports: L.transports.map((t) => (t === a || t === b ? { ...t, ticket: "SD-2001" } : t)),
    };
    expect(businessChanges(shared).map((x) => x.id)).toEqual(["SD-1057"]);
    expect(businessChangeOf(shared, a.id)).toBeUndefined();
  });

  it("is blocked while the iFlow blocks, waits for the transport's review, and is ready after both", () => {
    const bc = businessChangeOf(L, "K4DK900231");
    if (!bc) throw new Error("no business change");
    const before = businessChangeReadiness(L, bc, "K4P", new Map());
    expect([before.decision, before.ready]).toEqual(["BLOCK", false]);
    expect(before.members.map((m) => m.decision)).toEqual([undefined, "BLOCK", "PASS"]);
    expect(before.members[1]?.blockers).toEqual([
      expect.stringContaining("non_production_endpoint"),
      expect.stringContaining("payload_logging"),
    ]);
    const fixed = withParameters(L, [
      {
        iflow: IFLOW,
        system: "K4P",
        key: "PricingEndpoint",
        value: PRD_ENDPOINT,
        updatedBy: "u",
        updatedByName: null,
        updatedAt: new Date(),
      },
      {
        iflow: IFLOW,
        system: "K4P",
        key: "EnablePayloadLogging",
        value: "false",
        updatedBy: "u",
        updatedByName: null,
        updatedAt: new Date(),
      },
    ]);
    const waiting = businessChangeReadiness(fixed, bc, "K4P", new Map());
    expect([waiting.decision, waiting.ready]).toEqual([undefined, false]);
    const reviewed = new Map([
      ["K4DK900231", { id: "r-1", decision: "WARN", at: "2026-12-17T14:00:00.000Z" }],
    ]);
    const ready = businessChangeReadiness(fixed, bc, "K4P", reviewed);
    expect([ready.decision, ready.ready, ready.members[0]?.reviewId]).toEqual(["WARN", true, "r-1"]);
  });
});

describe("a release of the iFlow package and the MTA", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  }, 60_000);
  const items = [
    { kind: "cpi_package" as const, ref: "com.kestrel.pricing", version: "2.1.0" },
    { kind: "mta_archive" as const, ref: "kestrel.pricing", version: "1.5.0" },
  ];

  it("stops at the review while PRD's values point at the QA host", async () => {
    const { id } = await createRelease(w.c, w.ws, w.rm, {
      name: "Pricing sync",
      kind: "urgent",
      items,
      via: "ui",
    });
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("blocked");
    const detail = r.stages.find((s) => s.id === "review")?.detail as {
      reviews: Array<{ transport: string; decision: string; blockers?: string[]; note?: string }>;
      blocking: string[];
    };
    expect(detail.blocking).toEqual(["com.kestrel.pricing"]);
    expect(detail.reviews.map((x) => `${x.transport}:${x.decision}`)).toEqual([
      "com.kestrel.pricing:BLOCK",
      "kestrel.pricing:PASS",
    ]);
    expect(detail.reviews[0]?.blockers).toEqual([
      expect.stringContaining("non_production_endpoint"),
      expect.stringContaining("payload_logging"),
    ]);
    expect(detail.reviews[1]?.note).toBe(`reviewed as change ${MTA_CHANGE}`);
  });

  it("passes once the parameter manager holds PRD's values, and backs up what each deploy replaces", async () => {
    await fixPrd(w);
    const { id } = await createRelease(w.c, w.ws, w.rm, {
      name: "Pricing sync, fixed",
      kind: "urgent",
      items,
      via: "ui",
    });
    await w.engine.runUntilIdle();
    let r = await getRelease(w.t.db, w.ws, id);
    expect(r.stages.find((s) => s.id === "review")?.status).toBe("passed");
    await decide(w.c, w.ws, w.cab, id, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash: r.manifestHash ?? "",
      via: "ui",
    });
    await w.engine.runUntilIdle();
    r = await getRelease(w.t.db, w.ws, id);
    expect(r.deployments.map((d) => `${d.system}:${d.ref}:${d.version}:${d.status}`)).toEqual([
      "K4P:com.kestrel.pricing:2.1.0:deployed",
      "K4P:kestrel.pricing:1.5.0:deployed",
    ]);
    const history = await artifactHistory(w.t.db, w.ws, "cpi_package", "com.kestrel.pricing");
    expect(history).toHaveLength(1);
    expect(history[0]?.backup).toMatchObject({
      version: "2.0.3",
      system: "K4P",
      objects: ["IFLW:Pricing_Replication"],
    });
    // The copy holds the version PRD ran, with the parameter values in effect then.
    const [copy] = await withWorkspace(w.t.db, w.ws, (tx) =>
      tx.select().from(schema.artifactBackups).where(eq(schema.artifactBackups.ref, "com.kestrel.pricing")),
    );
    const content = copy?.content as {
      objects: Record<string, { iflow?: { version?: string } }>;
      parameters: Record<string, Record<string, string>>;
    };
    expect(content.objects["IFLW:Pricing_Replication"]?.iflow?.version).toBe("2.0.3");
    expect(content.parameters[IFLOW]).toMatchObject({
      PricingEndpoint: PRD_ENDPOINT,
      EnablePayloadLogging: "false",
    });
    const mta = await artifactHistory(w.t.db, w.ws, "mta_archive", "kestrel.pricing");
    expect(mta[0]?.backup).toMatchObject({ version: "1.4.0", objects: ["MTAR:kestrel.pricing"] });

    // Rolled back: each package goes back to its backup, checked against its hash.
    await rollbackRelease(w.c, w.ws, w.rm, id, "Price lists arrive twice in the stores");
    await w.engine.runUntilIdle();
    r = await getRelease(w.t.db, w.ws, id);
    expect(r.status).toBe("rolled_back");
    const restored = r.rollbacks.map(
      (b) => b.restored as { version: string; backup: string; intact: boolean },
    );
    expect(restored.map((x) => `${x.version}:${x.intact}`).sort()).toEqual(["1.4.0:true", "2.0.3:true"]);
    expect(restored.map((x) => x.backup).sort()).toEqual([history[0]?.backup?.id, mta[0]?.backup?.id].sort());
  });

  it("never rewrites a backup", async () => {
    const tamper = withWorkspace(w.t.db, w.ws, (tx) =>
      tx
        .update(schema.artifactBackups)
        .set({ hash: "0".repeat(64) })
        .where(eq(schema.artifactBackups.ref, "com.kestrel.pricing")),
    );
    await expect(tamper).rejects.toThrow();
  });
});
