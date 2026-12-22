/**
 * Passkey-signed approvals (plan P9): the challenge is the manifest's SHA-256, the passkey is the
 * approver's own, the person is verified, the origin is TRiage's, and a signature counts once. The
 * release policy sees the verified signature; the approval keeps what an auditor needs to check it.
 */
import { LandscapeIndex } from "@triage/core";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { BUILTIN_FILES, CONFIG_PATH } from "@triage/policies";
import { Engine, TestClock } from "@triage/workflows/engine";
import { releaseWorkflows } from "@triage/workflows/release";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Actor,
  activatePolicy,
  approvalNeeds,
  approvalOptions,
  createPolicy,
  createPolicyEngine,
  createRelease,
  decide,
  getRelease,
  linkKey,
  PgWorkflowStore,
  type ReleaseContext,
  releaseActivities,
  ServiceError,
  startDemo,
} from "../src/index";
import {
  type FakePasskey,
  fakePasskey,
  registerPasskey,
  type TestPlatform,
  testPlatform,
} from "../src/testing";

const idx = new LandscapeIndex(demoLandscape());
const T0 = Date.UTC(2026, 11, 17, 14, 0);
const KEY = linkKey("test-only-auth-secret-0123456789abcdef");
const WEBAUTHN = { rpID: "localhost", origins: ["http://localhost:3040"] };
const ITEMS = [
  { kind: "transport" as const, ref: "K4DK900231" },
  { kind: "transport" as const, ref: "K4DK900224" },
];
const LINK = "https://ci.acme.test/runs/4711";

interface World {
  t: TestPlatform;
  engine: Engine;
  clock: TestClock;
  c: ReleaseContext;
  ws: string;
  userId: string;
  as: Record<"meera" | "sara" | "arjun" | "kiran", Actor>;
}

async function world(): Promise<World> {
  const t = await testPlatform();
  const v = await t.visitor();
  const { workspaceId } = await startDemo(t, v.headers);
  const clock = new TestClock(T0);
  const policy = createPolicyEngine();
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
  const c: ReleaseContext = {
    db: t.db,
    landscape: () => idx,
    workflows: {
      start: (r, type, input) => engine.start(r, type, input),
      signal: (r, n, p) => engine.signal(r, n, p),
      history: (r) => engine.history(r),
    },
    now: () => new Date(clock.now()),
    policy,
    webauthn: WEBAUTHN,
  };
  const persona = (name: string, role: string): Actor => ({ type: "demo", id: v.userId, name, role });
  return {
    t,
    engine,
    clock,
    c,
    ws: workspaceId,
    userId: v.userId,
    as: {
      meera: persona("Meera", "release_manager"),
      sara: persona("Sara", "qa"),
      arjun: persona("Arjun", "cab"),
      kiran: persona("Kiran", "admin"),
    },
  };
}

const challengeOf = (manifestHash: string) => Buffer.from(manifestHash, "hex").toString("base64url");

async function failure(p: Promise<unknown>): Promise<ServiceError> {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ServiceError);
  return e as ServiceError;
}

describe("a CAB approval signed with a passkey", () => {
  let w: World;
  let key: FakePasskey;
  let id: string;
  let hash: string;
  beforeAll(async () => {
    w = await world();
    ({ id } = await createRelease(w.c, w.ws, w.as.meera, {
      name: "Campaign pricing",
      kind: "normal",
      items: ITEMS,
      via: "ui",
    }));
    await w.engine.runUntilIdle();
    hash = (await getRelease(w.t.db, w.ws, id)).manifestHash ?? "";
    await decide(w.c, w.ws, w.as.sara, id, {
      stageId: "approve-qa",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
      evidence: {
        link: LINK,
        runs: ["SD-PRICE", "SD-CAMPAIGN", "SD-ORDER", "SD-REPORT", "SD-AUTH", "SD-DISCOUNT", "SD-LIMIT"].map(
          (test) => ({ test, result: "passed" as const }),
        ),
      },
    });
    await w.engine.runUntilIdle();
    key = fakePasskey();
  }, 60_000);

  it("tells each approval stage what the policy needs", async () => {
    const r = await getRelease(w.t.db, w.ws, id);
    const needs = await approvalNeeds(
      w.c,
      w.ws,
      r.stages.flatMap((s) => (s.spec ? [s.spec] : [])),
    );
    expect(needs).toEqual({
      "approve-qa": { signature: null, evidence: "required" },
      "approve-cab": { signature: "required", evidence: null },
    });
  });

  it("needs a passkey on the account before it can start", async () => {
    const e = await failure(approvalOptions(w.c, w.ws, w.as.arjun, id, "approve-cab"));
    expect([e.status, e.code]).toEqual([409, "no_passkey"]);
  });

  it("asks the browser to sign the manifest's SHA-256 with the approver's own passkeys", async () => {
    await registerPasskey(w.t.db, w.userId, key);
    const { options, manifestHash } = await approvalOptions(w.c, w.ws, w.as.arjun, id, "approve-cab");
    expect(manifestHash).toBe(hash);
    expect(options).toMatchObject({
      challenge: challengeOf(hash),
      rpId: "localhost",
      userVerification: "required",
      allowCredentials: [{ id: key.credentialID, type: "public-key", transports: ["internal"] }],
    });
    // A stage that isn't waiting has nothing to sign.
    const e = await failure(approvalOptions(w.c, w.ws, w.as.arjun, id, "approve-qa"));
    expect(e.status).toBe(409);
  });

  it("refuses a signature over another manifest, from another site, or without the person verified", async () => {
    const cab = {
      stageId: "approve-cab",
      decision: "approve" as const,
      manifestHash: hash,
      via: "ui" as const,
    };
    const other = await failure(
      decide(w.c, w.ws, w.as.arjun, id, { ...cab, assertion: key.sign(challengeOf("ab".repeat(32))) }),
    );
    expect([other.status, other.code]).toEqual([403, "bad_signature"]);
    const phished = await failure(
      decide(w.c, w.ws, w.as.arjun, id, {
        ...cab,
        assertion: key.sign(challengeOf(hash), { origin: "https://triage-login.example" }),
      }),
    );
    expect(phished.message).toMatch(/origin/i);
    const unverified = await failure(
      decide(w.c, w.ws, w.as.arjun, id, {
        ...cab,
        assertion: key.sign(challengeOf(hash), { verified: false }),
      }),
    );
    expect(unverified.code).toBe("bad_signature");
    // Someone else's passkey, even one that signs correctly, isn't the approver's.
    const stranger = fakePasskey();
    const s2 = await w.t.signUp("mallory@acme.test", "Mallory");
    await registerPasskey(w.t.db, s2.userId, stranger);
    const notYours = await failure(
      decide(w.c, w.ws, w.as.arjun, id, { ...cab, assertion: stranger.sign(challengeOf(hash)) }),
    );
    expect(notYours.message).toBe("that passkey isn't one of yours");
    expect((await getRelease(w.t.db, w.ws, id)).approvals).toHaveLength(1);
  });

  it("counts a good signature, which the policy sees, and keeps what an auditor checks it with", async () => {
    const ok = await decide(w.c, w.ws, w.as.arjun, id, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
      assertion: key.sign(challengeOf(hash)),
    });
    expect(ok.policy?.warn).toEqual([]);
    const [row] = await withWorkspace(w.t.db, w.ws, (tx) =>
      tx.select().from(schema.approvals).where(eq(schema.approvals.id, ok.approvalId)),
    );
    expect(row?.assertion).toMatchObject({
      verified: true,
      manifestHash: hash,
      credential: key.credentialID,
      publicKey: key.publicKey,
      // The authenticator counts every assertion, the refused ones too.
      counter: 4,
      userVerified: true,
      rpID: "localhost",
      origin: "http://localhost:3040",
      signatureHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const [stored] = await w.t.db
      .select()
      .from(schema.passkeys)
      .where(eq(schema.passkeys.credentialID, key.credentialID));
    expect(stored?.counter).toBe(4);
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.approvals.find((a) => a.stageId === "approve-cab")).toMatchObject({
      actor: "Arjun",
      signed: true,
    });
    // Signed approvals leave the policy stage nothing to say about signatures.
    const stage = r.stages.find((s) => s.id === "policy-K4P");
    expect(stage?.status).toBe("passed");
    expect(stage?.detail?.warn).toEqual([]);
  });
});

describe("an urgent fix's review after the deploy", () => {
  it("can't reuse the signature of its approval", async () => {
    const w = await world();
    const key = fakePasskey();
    await registerPasskey(w.t.db, w.userId, key);
    const { id } = await createRelease(w.c, w.ws, w.as.meera, {
      name: "Hotfix pricing",
      kind: "urgent",
      items: ITEMS,
      via: "ui",
    });
    await w.engine.runUntilIdle();
    const hash = (await getRelease(w.t.db, w.ws, id)).manifestHash ?? "";
    const signed = key.sign(challengeOf(hash));
    await decide(w.c, w.ws, w.as.arjun, id, {
      stageId: "approve-cab",
      decision: "approve",
      manifestHash: hash,
      via: "ui",
      assertion: signed,
    });
    await w.engine.runUntilIdle();
    const r = await getRelease(w.t.db, w.ws, id);
    expect(r.stages.find((s) => s.id === "post-review")?.status).toBe("waiting");
    const e = await failure(
      decide(w.c, w.ws, w.as.kiran, id, {
        stageId: "post-review",
        decision: "approve",
        manifestHash: hash,
        via: "ui",
        assertion: signed,
      }),
    );
    expect([e.status, e.message]).toEqual([409, "this signature was used for an approval already"]);
  }, 60_000);
});

describe("a workspace that makes signatures a warning", () => {
  it("recommends a passkey instead of requiring one", async () => {
    const w = await world();
    const shipped = JSON.parse(BUILTIN_FILES[CONFIG_PATH] ?? "{}") as { controls: Record<string, string> };
    const pc = { db: w.t.db, engine: w.c.policy ?? createPolicyEngine(), now: w.c.now };
    const v = await createPolicy(pc, w.ws, w.as.kiran, {
      path: CONFIG_PATH,
      source: JSON.stringify({ ...shipped, controls: { ...shipped.controls, signatures: "warn" } }),
    });
    await activatePolicy(pc, w.ws, w.as.kiran, v.id);
    const needs = await approvalNeeds(w.c, w.ws, [
      { id: "approve-cab", kind: "approval", role: "cab", slaHours: 48, escalateTo: "admin" },
    ]);
    expect(needs["approve-cab"]).toEqual({ signature: "recommended", evidence: null });
  }, 60_000);
});
