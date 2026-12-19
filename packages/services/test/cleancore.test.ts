import {
  type ChangeSet,
  type CleanCoreCatalog,
  type CleanCoreEntry,
  type Landscape,
  LandscapeIndex,
  type ObjectVersion,
} from "@triage/core";
import { demoLandscape } from "@triage/evals/demo";
import { BUILTIN_FILES, checkPack, type PolicyInput, ReleasePolicy } from "@triage/policies";
import { describe, expect, it } from "vitest";
import { CleanCore, type FixModel, type HistoryPass, itemsOf, suggestFix } from "../src/index";

/** A few real entries of SAP's Cloudification Repository (commit b59b7b98). */
const ENTRIES: CleanCoreEntry[] = [
  { key: "TABL:BSEG", state: "notToBeReleased", successors: [{ key: "DDLS:I_OPERATIONALACCTGDOCITEM" }] },
  { key: "DDLS:I_OPERATIONALACCTGDOCITEM", state: "released", successors: [] },
  { key: "FUNC:POPUP_TO_CONFIRM", state: "classicAPI", successors: [] },
  { key: "DTEL:BUKRS", state: "released", successors: [] },
  { key: "DTEL:GJAHR", state: "released", successors: [] },
  { key: "DTEL:KUNNR", state: "released", successors: [] },
  { key: "DTEL:MATNR", state: "released", successors: [] },
  { key: "DTEL:VKORG", state: "released", successors: [] },
];
const catalog: CleanCoreCatalog = (() => {
  const m = new Map(ENTRIES.map((e) => [e.key, e]));
  return { get: (k) => m.get(k), commit: "b59b7b986098db4d7fb385f90ad4a0fca18dfe7d" };
})();

const CONFIRM_V1 = `REPORT zr_sd_confirm.

START-OF-SELECTION.
  WRITE / 'ready'.
`;

/** Line 6 asks with a classic API, POPUP_TO_CONFIRM (Level B); line 11 writes to BSEG (Level D). */
const CONFIRM_V2 = `REPORT zr_sd_confirm.

DATA lv_answer TYPE c LENGTH 1.

START-OF-SELECTION.
  CALL FUNCTION 'POPUP_TO_CONFIRM'
    EXPORTING
      text_question = 'Post the correction?'
    IMPORTING
      answer        = lv_answer.
  UPDATE bseg SET sgtxt = 'corrected' WHERE bukrs = '1000'.
  WRITE / lv_answer.
`;

/** The demo landscape with a report whose new version writes to BSEG and asks through a classic API. */
function landscape(): Landscape {
  const L = demoLandscape();
  const change: ChangeSet = {
    id: "K4DK900610",
    kind: "transport",
    description: "Posting correction: confirm and fix item texts",
    ticket: "FI-0420",
    author: "AISHA",
    status: "released",
    tasks: [{ id: "K4DK900611", owner: "AISHA", status: "released" }],
    exportedAt: "2026-12-14T09:00:00Z",
    items: [{ key: "PROG:ZR_SD_CONFIRM", v: 2, op: "modify" }],
    customizing: [],
    imported: {},
    attributes: {},
  };
  const versions: ObjectVersion[] = [
    { v: 1, source: CONFIRM_V1, attrs: { programType: "executable" } },
    { v: 2, transport: change.id, source: CONFIRM_V2, attrs: { programType: "executable" } },
  ];
  return {
    ...L,
    objects: [...L.objects, { key: "PROG:ZR_SD_CONFIRM", package: "ZKST_FI", versions }],
    transports: [...L.transports, change],
  };
}

const idx = new LandscapeIndex(landscape());
const advisor = new CleanCore(catalog, catalog.commit);

describe("levels per object, change, package and system", () => {
  it("grades a change against the target before it", () => {
    const r = advisor.change(idx, "K4DK900592", "K4P");
    expect(r).toMatchObject({ change: "K4DK900592", target: "K4P", level: "C", introduced: "A" });
    const posting = r.objects[0];
    expect(posting?.before).toEqual({ v: 1, level: "C" });
    // Reading BSEG was there before; the fiscal year parameter is new, and released.
    expect(posting?.introduced).toEqual(["DTEL:GJAHR|r"]);
    const hero = advisor.change(idx, "K4DK900231", "K4P");
    // The pricing report reads the same released data elements as before: it adds no use.
    expect([hero.level, hero.introduced]).toEqual(["A", null]);
    expect(() => advisor.change(idx, "K4DK999999", "K4P")).toThrow(/unknown change/);
  });

  it("adds what a model or a rule could fix, and each successor's level", () => {
    const r = advisor.change(idx, "K4DK900610", "K4P");
    expect([r.level, r.introduced]).toEqual(["D", "D"]);
    const view = advisor.view(idx, r.objects[0] as never, true);
    const by = Object.fromEntries(view.uses.map((u) => [`${u.object}|${u.write ? "w" : "r"}`, u]));
    expect(by["TABL:BSEG|w"]).toMatchObject({ level: "D", reason: "writes_sap_table", fixable: "model" });
    expect(by["FUNC:POPUP_TO_CONFIRM|r"]).toMatchObject({ level: "B", fixable: "model" });
    const posting = advisor.view(idx, advisor.change(idx, "K4DK900592", "K4P").objects[0] as never, false);
    expect(posting.uses.find((u) => u.object === "TABL:BSEG")).toMatchObject({
      fixable: "rules",
      successorLevels: [{ key: "DDLS:I_OPERATIONALACCTGDOCITEM", level: "A", state: "released" }],
    });
    expect(posting.package).toBe("ZKST_FI");
  });

  it("rolls packages and the system up, worst first", () => {
    const sys = advisor.system(idx, "K4P");
    expect(sys.rollup.level).toBe("C");
    expect(sys.packages[0]).toMatchObject({ package: "ZKST_FI", level: "C" });
    const fi = advisor.package(idx, "K4P", "zkst_fi");
    expect(fi.objects.map((o) => [o.key, o.level])).toEqual([
      ["PROG:ZR_FI_POSTING", "C"],
      ["PROG:ZR_SD_CONFIRM", null],
    ]);
    expect(() => advisor.package(idx, "K4P", "ZKST_NONE")).toThrow(/has no code/);
  });
});

describe("fixes", () => {
  const ask = {
    idx,
    advisor,
    change: "K4DK900592",
    target: "K4P",
    object: "PROG:ZR_FI_POSTING",
    use: "TABL:BSEG|r",
  };

  it("shows the rule's patch for a read of BSEG once abaplint finds nothing new", async () => {
    const fix = await suggestFix(ask);
    if (fix.status !== "verified") throw new Error(JSON.stringify(fix));
    expect(fix).toMatchObject({
      by: "rules",
      successor: "DDLS:I_OPERATIONALACCTGDOCITEM",
      levelBefore: "C",
      levelAfter: "A",
      check: { tool: "abaplint", newIssues: 0 },
    });
    expect(fix.after).toContain("FROM i_operationalacctgdocitem");
    expect(fix.after).toContain("AccountingDocument AS belnr");
    expect(fix.check.checked).toBeGreaterThan(0);
    expect(await suggestFix({ ...ask, use: "DTEL:BUKRS|r" })).toMatchObject({
      status: "none",
      reason: "a released API needs no fix",
    });
  });

  const confirm = { idx, advisor, change: "K4DK900610", target: "K4P", object: "PROG:ZR_SD_CONFIRM" };

  it("asks for a model when no rule fits, and checks what the model writes", async () => {
    expect(await suggestFix({ ...confirm, use: "FUNC:POPUP_TO_CONFIRM|r" })).toMatchObject({
      status: "none",
      modelMay: true,
    });
    const seen: string[] = [];
    // A model that replaces the popup with a message, keeping the answer variable set.
    const good: FixModel = async (req) => {
      seen.push(`${req.use.object} ${req.successors.length}`);
      return {
        edits: [
          {
            line: 6,
            old: [
              "CALL FUNCTION 'POPUP_TO_CONFIRM'",
              "EXPORTING",
              "text_question = 'Post the correction?'",
              "IMPORTING",
              "answer        = lv_answer.",
            ],
            new: ["  MESSAGE 'Posting the correction' TYPE 'I'.", "  lv_answer = '1'."],
          },
        ],
        explanation: "Tells the user instead of asking.",
      };
    };
    const fix = await suggestFix({ ...confirm, use: "FUNC:POPUP_TO_CONFIRM|r", model: good });
    expect(seen).toEqual(["FUNC:POPUP_TO_CONFIRM 0"]);
    expect(fix).toMatchObject({ status: "verified", by: "model", levelBefore: "D", levelAfter: "D" });
  });

  it("rejects a model's patch that breaks the code, misses its lines or keeps the use", async () => {
    const use = "FUNC:POPUP_TO_CONFIRM|r";
    const broken: FixModel = async () => ({
      edits: [{ line: 12, old: ["WRITE / lv_answer."], new: ["  WRITE / lv_answer"] }],
      explanation: "Drops a period.",
    });
    const r1 = await suggestFix({ ...confirm, use, model: broken });
    expect(r1).toMatchObject({ status: "rejected", by: "model" });
    expect(r1.status === "rejected" && r1.newIssues && r1.newIssues.length > 0).toBe(true);
    const misplaced: FixModel = async () => ({
      edits: [{ line: 3, old: ["WRITE 'x'."], new: [] }],
      explanation: "x",
    });
    expect(await suggestFix({ ...confirm, use, model: misplaced })).toMatchObject({
      status: "rejected",
      reason: "the patch expects other code at line 3",
    });
    const same: FixModel = async () => ({
      edits: [{ line: 12, old: ["WRITE / lv_answer."], new: ["  WRITE: / lv_answer."] }],
      explanation: "Reformats.",
    });
    expect(await suggestFix({ ...confirm, use, model: same })).toMatchObject({
      status: "rejected",
      reason: "the patch still uses POPUP_TO_CONFIRM as often as before",
    });
    const declines: FixModel = async () => ({ declined: "the model declined: no successor" });
    expect(await suggestFix({ ...confirm, use, model: declines })).toMatchObject({
      status: "none",
      reason: "the model declined: no successor",
    });
  });

  it("refuses what it can't fix", async () => {
    await expect(suggestFix({ ...ask, change: "K4DK900231" })).rejects.toThrow(
      /doesn't ship PROG:ZR_FI_POSTING/,
    );
    await expect(suggestFix({ ...ask, use: "TABL:MARA|r" })).rejects.toThrow(/doesn't use TABL:MARA/);
  });
});

describe("the trend", () => {
  /** The in-memory landscape's history, as the landscape source passes it. */
  const pass: HistoryPass = async (target, each) => {
    const L = idx.landscape;
    const seen: Array<readonly [string, ObjectVersion]> = [];
    for (const o of L.objects)
      for (const v of o.versions) {
        const imported = v.transport
          ? L.transports.find((t) => t.id === v.transport)?.imported[target]
          : true;
        if (imported) seen.push([o.key, v]);
      }
    await each(seen);
    return seen.length;
  };

  it("is pending until the system's history is graded, then counts each month", async () => {
    const fresh = new CleanCore(catalog);
    const first = fresh.trend(idx, "K4P", pass);
    expect(first.status).toBe("pending");
    await new Promise((r) => setTimeout(r, 50));
    const r = fresh.trend(idx, "K4P", pass, { package: "ZKST_FI" });
    if (r.status !== "ready") throw new Error(JSON.stringify(r));
    expect(r.versions).toBeGreaterThan(0);
    expect(r.package).toBe("ZKST_FI");
    // Nothing in the demo is imported into production with a date: the base state is all there is.
    expect(r.points).toEqual([]);
  });
});

describe("the release policy's clean_core control", () => {
  const program = checkPack(BUILTIN_FILES);
  if (!program.ok) throw new Error("the shipped pack doesn't compile");
  const deploy = program.program.evaluate("data.triage.fixtures.deploy").value as PolicyInput;
  const policy = new ReleasePolicy();

  it("denies a change that adds Level D on its way to production, with the uses in words", () => {
    const items = itemsOf(idx, [{ kind: "transport", ref: "K4DK900610" }], (ref) =>
      advisor.policyLevels(idx, ref, "K4P"),
    );
    expect(items[0]?.objects[0]?.clean_core).toEqual({
      level: "D",
      introduced: "D",
      uses: ["writes to BSEG"],
      introduced_uses: ["writes to BSEG"],
    });
    const d = policy.decide({ ...deploy, items });
    expect(d.allow).toBe(false);
    expect(d.deny.filter((f) => f.control === "clean_core")).toEqual([
      {
        control: "clean_core",
        rule: "level",
        level: "deny",
        subject: "PROG:ZR_SD_CONFIRM",
        message:
          "K4DK900610 ships PROG:ZR_SD_CONFIRM at clean-core Level D (writes to BSEG); this policy allows Level C at most in production",
      },
    ]);
  });

  it("lets Level C through, and objects without levels", () => {
    const items = itemsOf(idx, [{ kind: "transport", ref: "K4DK900592" }], (ref) =>
      advisor.policyLevels(idx, ref, "K4P"),
    );
    expect(items[0]?.objects[0]?.clean_core).toMatchObject({ level: "C", introduced: "A" });
    expect(policy.decide({ ...deploy, items }).deny.filter((f) => f.control === "clean_core")).toEqual([]);
    const plain = itemsOf(idx, [{ kind: "transport", ref: "K4DK900610" }]);
    expect(plain[0]?.objects[0]).not.toHaveProperty("clean_core");
    expect(policy.decide({ ...deploy, items: plain }).deny.filter((f) => f.control === "clean_core")).toEqual(
      [],
    );
  });
});
