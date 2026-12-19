import type { CleanCoreCatalog, CleanCoreEntry } from "@triage/core";
import { describe, expect, it } from "vitest";
import {
  cleanCoreMetrics,
  invariance,
  levelCases,
  OP12,
  PROBES,
  patchCases,
  probePool,
  scoreLevel,
} from "../src/cleancore/eval";
import { Snapshot, type SnapshotObject } from "../src/mutation/snapshot";

/** The clean-core eval (plan P10) on a two-object repository and a small repository of SAP objects. */

const CLASS = `CLASS zcl_cc_a DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS total
      IMPORTING iv_count TYPE i
      RETURNING VALUE(rv_total) TYPE i.
    METHODS run.
ENDCLASS.

CLASS zcl_cc_a IMPLEMENTATION.
  METHOD total.
    DATA lv_sum TYPE i.
    DO iv_count TIMES.
      lv_sum = lv_sum + sy-index.
    ENDDO.
    rv_total = lv_sum.
  ENDMETHOD.

  METHOD run.
    DATA lv_count TYPE i.
    lv_count = total( 3 ).
  ENDMETHOD.
ENDCLASS.
`;

const PROGRAM = `REPORT zr_cc_b.

START-OF-SELECTION.
  PERFORM main.

FORM main.
  DATA lv_text TYPE string.
  lv_text = 'hello'.
  WRITE / lv_text.
ENDFORM.

FORM other.
  DATA lv_number TYPE i.
  lv_number = 2.
  WRITE / lv_number.
ENDFORM.
`;

function snapshot(): Snapshot {
  const objects: SnapshotObject[] = [
    {
      key: "CLAS:ZCL_CC_A",
      type: "CLAS",
      name: "ZCL_CC_A",
      package: "ZCC",
      version: { v: 1, files: { "zcl_cc_a.clas.abap": CLASS } },
    },
    {
      key: "PROG:ZR_CC_B",
      type: "PROG",
      name: "ZR_CC_B",
      package: "ZCC",
      version: { v: 1, files: { "zr_cc_b.prog.abap": PROGRAM } },
    },
  ];
  return new Snapshot("test", objects);
}

const ENTRIES: CleanCoreEntry[] = [
  { key: "DTEL:BUKRS", state: "released", successors: [] },
  { key: "CLAS:CL_ABAP_TYPEDESCR", state: "released", successors: [] },
  { key: "CLAS:CL_GUI_ALV_GRID", state: "classicAPI", successors: [] },
  { key: "DTEL:BUZEI", state: "notToBeReleased", successors: [] },
  { key: "CLAS:CL_ABAP_DOCU_INTERNAL", state: "noAPI", successors: [] },
  { key: "DTEL:DATN", state: "released", successors: [] },
  { key: "DTEL:OLD_ONE", state: "deprecated", successors: [{ key: "DTEL:BUKRS" }] },
  { key: "TABL:BSEG", state: "notToBeReleased", successors: [{ key: "DDLS:I_OPERATIONALACCTGDOCITEM" }] },
  { key: "TABL:MARA", state: "notToBeReleased", successors: [{ key: "DDLS:I_PRODUCT" }] },
  { key: "TABL:T001", state: "notToBeReleased", successors: [{ key: "DDLS:I_COMPANYCODE" }] },
  { key: "TABL:KNA1", state: "notToBeReleased", successors: [{ key: "DDLS:I_CUSTOMER" }] },
  { key: "TABL:VBAK", state: "notToBeReleased", successors: [{ key: "DDLS:I_SALESDOCUMENT" }] },
];
const byKey = new Map(ENTRIES.map((e) => [e.key, e]));
const catalog: CleanCoreCatalog = { get: (k) => byKey.get(k.toUpperCase()), commit: "test" };

describe("probe pool", () => {
  it("keeps declarable objects by state, without ABAP's built-in type names", () => {
    const pool = probePool(ENTRIES, catalog);
    expect(pool.released).toEqual(["CLAS:CL_ABAP_TYPEDESCR", "DTEL:BUKRS"]);
    expect(pool.classicAPI).toEqual(["CLAS:CL_GUI_ALV_GRID"]);
    expect(pool.notToBeReleased).toEqual(["DTEL:BUZEI"]);
    expect(pool.noAPI).toEqual(["CLAS:CL_ABAP_DOCU_INTERNAL"]);
    // Tables aren't declared with TYPE here, and DATN is ABAP's own date type.
    expect(Object.values(pool).flat()).not.toContain("DTEL:DATN");
    expect(Object.values(pool).flat()).not.toContain("TABL:BSEG");
  });
});

describe("operator 12 and the level probes", () => {
  const snap = snapshot();
  const pool = probePool(ENTRIES, catalog);
  const cases = levelCases([snap], 2, 7, pool, 1);

  it("builds each kind with its label from construction", () => {
    const kinds = new Set(cases.map((c) => c.variant));
    for (const v of [...OP12, ...PROBES]) expect(kinds).toContain(v);
    const write = cases.find((c) => c.variant === "write_sap_table");
    expect(write?.expected).toMatchObject({ level: "D", use: { reason: "writes_sap_table" } });
    expect(write?.version.attrs?.languageVersion).toBeUndefined();
    const cloud = cases.find((c) => c.variant === "cloud_not_released");
    expect(cloud?.expected).toMatchObject({ level: "D", use: { reason: "not_released_in_cloud" } });
    expect(cloud?.version.attrs?.languageVersion).toBe("cloud");
    expect(cases.find((c) => c.variant === "probe_B")?.expected).toMatchObject({
      level: "B",
      use: { object: "CLAS:CL_GUI_ALV_GRID" },
    });
    // One case per object and variant: never two mutations of one object in a variant.
    for (const v of [...OP12, ...PROBES]) {
      const objects = cases.filter((c) => c.variant === v).map((c) => c.object);
      expect(new Set(objects).size).toBe(objects.length);
    }
  });

  it("is deterministic for a seed", () => {
    const again = levelCases([snapshot()], 2, 7, pool, 1);
    expect(again.map((c) => `${c.id} ${c.object} ${c.site}`)).toEqual(
      cases.map((c) => `${c.id} ${c.object} ${c.site}`),
    );
  });

  it("finds the advisor right on every case, at the inserted line", () => {
    const results = cases.map((c) => scoreLevel(c, catalog));
    expect(results.filter((r) => !r.correct)).toEqual([]);
    for (const r of results) expect(r.found?.line).toBe(r.expected.use.line);
  });

  it("scores a wrong level as wrong", () => {
    const probe = cases.find((c) => c.variant === "probe_A");
    if (!probe) throw new Error("no probe_A case");
    const wrong = { ...probe, expected: { ...probe.expected, level: "B" as const } };
    expect(scoreLevel(wrong, catalog).correct).toBe(false);
  });
});

describe("harmless mutations and patches", () => {
  it("leaves every object's level and uses alone under H1–H4", () => {
    const inv = invariance([snapshot()], catalog, 2);
    expect(inv.length).toBeGreaterThan(0);
    expect(inv.filter((r) => !r.correct)).toEqual([]);
  });

  it("verifies the rule's patch for each mapped table with abaplint", () => {
    const patches = patchCases([snapshot()], catalog, 1);
    expect(patches.map((p) => p.table).sort()).toEqual([
      "TABL:BSEG",
      "TABL:KNA1",
      "TABL:MARA",
      "TABL:T001",
      "TABL:VBAK",
    ]);
    expect(patches.filter((p) => p.status !== "verified")).toEqual([]);
    const m = cleanCoreMetrics([], [], patches);
    expect(m.patchVerified.value).toBe(1);
    expect(m.shownPass.k).toBe(5);
  });
});
