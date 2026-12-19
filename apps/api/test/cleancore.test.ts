import { demoLandscape } from "@triage/evals/demo";
import { type CrCatalog, type CrEntry, indexCatalog } from "@triage/ingest";
import { CleanCore } from "@triage/services";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, harness, type Session } from "./helpers";

/** The clean-core advisor's routes (P10) on the demo landscape, with a few of the repository's entries. */

const entry = (key: string, state: CrEntry["state"], successors: string[] = []): CrEntry => ({
  key,
  tadir: key,
  state,
  softwareComponent: "S4CORE",
  applicationComponent: "FI-GL",
  successors: successors.map((s) => ({ key: s, tadir: s })),
  source: "releaseInfo",
});
const CATALOG: CrCatalog = {
  format: 1,
  commit: "b59b7b986098db4d7fb385f90ad4a0fca18dfe7d",
  files: ["src/objectReleaseInfo_PCELatest.json"],
  entries: [
    entry("TABL:BSEG", "notToBeReleased", ["DDLS:I_OPERATIONALACCTGDOCITEM"]),
    entry("DDLS:I_OPERATIONALACCTGDOCITEM", "released"),
    entry("DTEL:BUKRS", "released"),
    entry("DTEL:GJAHR", "released"),
    entry("DTEL:KUNNR", "released"),
    entry("DTEL:MATNR", "released"),
    entry("DTEL:VKORG", "released"),
  ],
};

const landscape = demoLandscape();
let k4qReady = false;

describe("the clean-core advisor's routes", () => {
  let h: Harness;
  let bare: Harness;
  let priya: Session;

  beforeAll(async () => {
    const index = indexCatalog(CATALOG);
    h = await harness({
      reviews: {
        landscape: () => landscape,
        // QA's code loads only when a test says so, as a freshly started server's would.
        prepare: async (sid) => {
          if (sid === "K4Q" && !k4qReady) await new Promise(() => {});
        },
        offlineReason: "no model provider is configured",
      },
      cleanCore: { advisor: new CleanCore(index, index.commit) },
    });
    priya = await h.t.signUp("priya@acme.test");
    await h.t.createOrg(priya, "Acme SAP");
    bare = await harness({
      reviews: { landscape: () => landscape, offlineReason: "no model provider is configured" },
      cleanCore: {},
    });
  }, 60_000);
  afterAll(async () => {
    await h?.t.close();
    await bare?.t.close();
  });

  it("rolls the system up, worst package first, naming the repository's commit", async () => {
    const res = await h.req("GET", "/v1/clean-core?system=K4P", { as: priya });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      system: string;
      catalog: { commit: string; entries: number };
      rollup: { level: string; counts: Record<string, number> };
      packages: Array<{ package: string; level: string | null }>;
    };
    expect(body.system).toBe("K4P");
    expect(body.catalog).toEqual({ commit: CATALOG.commit, entries: 7 });
    expect(body.rollup.level).toBe("C");
    expect(body.packages[0]).toMatchObject({ package: "ZKST_FI", level: "C" });
  });

  it("gives an object's uses with their levels and successors, as JSON or SARIF", async () => {
    const res = await h.req("GET", "/v1/objects/ZR_FI_POSTING/clean-core?system=K4P", { as: priya });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { key: string; level: string; uses: Array<Record<string, unknown>> };
    expect(body).toMatchObject({ key: "PROG:ZR_FI_POSTING", level: "C", package: "ZKST_FI", cloud: false });
    expect(body.uses[0]).toMatchObject({
      object: "TABL:BSEG",
      level: "C",
      why: "an internal SAP object, not released",
      successorLevels: [{ key: "DDLS:I_OPERATIONALACCTGDOCITEM", level: "A" }],
      fixable: "rules",
    });
    const sarif = await h.req("GET", "/v1/objects/PROG:ZR_FI_POSTING/clean-core?system=K4P&format=sarif", {
      as: priya,
    });
    expect(sarif.status).toBe(200);
    expect(sarif.headers.get("content-type")).toBe("application/sarif+json");
    const log = (await sarif.json()) as {
      version: string;
      runs: Array<{ results: Array<{ ruleId: string }> }>;
    };
    expect(log.version).toBe("2.1.0");
    expect(log.runs[0]?.results.map((r) => r.ruleId)).toEqual(["TRIAGE-CC-C1"]);
    expect((await h.req("GET", "/v1/objects/ZR_NOPE/clean-core", { as: priya })).status).toBe(404);
  });

  it("lists a package's objects", async () => {
    const res = await h.req("GET", "/v1/packages/ZKST_FI/clean-core?system=K4P", { as: priya });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      rollup: { level: string };
      objects: Array<{ key: string; counts: object }>;
    };
    expect(body.rollup.level).toBe("C");
    expect(body.objects).toEqual([
      // Production has version 1: BSEG and the company code, without the fiscal year.
      expect.objectContaining({
        key: "PROG:ZR_FI_POSTING",
        level: "C",
        uses: 2,
        counts: { A: 1, B: 0, C: 1, D: 0 },
      }),
    ]);
  });

  it("grades a change as it ships, and verifies the fix before showing it", async () => {
    const res = await h.req("GET", "/v1/changes/K4DK900592/clean-core?target=K4P", { as: priya });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      level: string;
      introduced: string;
      objects: Array<Record<string, unknown>>;
    };
    expect([body.level, body.introduced]).toEqual(["C", "A"]);
    expect(body.objects[0]).toMatchObject({ before: { v: 1, level: "C" }, introduced: ["DTEL:GJAHR|r"] });

    const fix = await h.req("POST", "/v1/changes/K4DK900592/clean-core/fix?target=K4P", {
      as: priya,
      body: { object: "PROG:ZR_FI_POSTING", use: "TABL:BSEG|r" },
    });
    expect(fix.status).toBe(200);
    const f = (await fix.json()) as {
      status: string;
      by: string;
      after: string;
      check: { newIssues: number };
    };
    expect(f).toMatchObject({ status: "verified", by: "rules", levelAfter: "A", check: { newIssues: 0 } });
    expect(f.after).toContain("FROM i_operationalacctgdocitem");
  });

  it("grades a page of the changes list at once", async () => {
    const res = await h.req("GET", "/v1/clean-core/changes?target=K4P&ids=K4DK900592,k4dk900231,K4DK999999", {
      as: priya,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      target: "K4P",
      levels: [
        { id: "K4DK900592", level: "C", introduced: "A" },
        { id: "K4DK900231", level: "A", introduced: null },
      ],
    });
    const many = Array.from({ length: 101 }, (_, i) => `K4DK9${String(i).padStart(5, "0")}`).join(",");
    expect((await h.req("GET", `/v1/clean-core/changes?ids=${many}`, { as: priya })).status).toBe(400);
  });

  it("asks again while a target's code loads, and grades history in the background", async () => {
    const res = await h.req("GET", "/v1/changes/K4DK900592/clean-core?target=K4Q", { as: priya });
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(((await res.json()) as { code: string }).code).toBe("loading");
    k4qReady = true;

    let trend = (await (await h.req("GET", "/v1/clean-core/trend?system=K4P", { as: priya })).json()) as {
      status: string;
    };
    for (let i = 0; i < 50 && trend.status === "pending"; i++) {
      await new Promise((r) => setTimeout(r, 20));
      trend = (await (await h.req("GET", "/v1/clean-core/trend?system=K4P", { as: priya })).json()) as {
        status: string;
      };
    }
    expect(trend).toMatchObject({ status: "ready", system: "K4P", package: null });
  });

  it("says when the repository isn't loaded, and needs a sign-in", async () => {
    const someone = await bare.t.signUp("meera@acme.test");
    await bare.t.createOrg(someone, "Acme SAP");
    const res = await bare.req("GET", "/v1/clean-core", { as: someone });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe("no_catalog");
    expect((await h.req("GET", "/v1/clean-core")).status).toBe(401);
  });
});
