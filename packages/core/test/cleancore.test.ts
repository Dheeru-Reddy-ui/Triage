import { describe, expect, it } from "vitest";
import { abapVersion, errorNamespaceFor, stateFiles } from "../src/abap/workspace";
import {
  abapGitUri,
  applyLineEdits,
  type CleanCoreCatalog,
  type CleanCoreEntry,
  checkPatch,
  cleanCoreSarif,
  codeFiles,
  entryLevel,
  introducedUses,
  levelTrend,
  objectCleanCore,
  rollup,
  ruleFix,
  useId,
  worst,
} from "../src/cleancore/index";
import { LandscapeIndex } from "../src/model/landscape";
import type { ObjectVersion } from "../src/model/types";
import { landscape, mod, obj, tr } from "./support/build";

/** A few real entries of SAP's Cloudification Repository (commit b59b7b98), as ingest indexes them. */
const ENTRIES: CleanCoreEntry[] = [
  { key: "TABL:BSEG", state: "notToBeReleased", successors: [{ key: "DDLS:I_OPERATIONALACCTGDOCITEM" }] },
  { key: "TABL:MARA", state: "notToBeReleased", successors: [{ key: "DDLS:I_PRODUCT" }] },
  { key: "TABL:T001", state: "notToBeReleased", successors: [{ key: "DDLS:I_COMPANYCODE" }] },
  { key: "DDLS:I_OPERATIONALACCTGDOCITEM", state: "released", successors: [] },
  { key: "DDLS:I_PRODUCT", state: "released", successors: [] },
  { key: "DDLS:I_COMPANYCODE", state: "released", successors: [] },
  { key: "FUNC:POPUP_TO_CONFIRM", state: "classicAPI", successors: [] },
  { key: "FUNC:BAPI_TRANSACTION_COMMIT", state: "released", successors: [] },
  { key: "CLAS:CL_ABAP_TYPEDESCR", state: "released", successors: [] },
  { key: "CLAS:CL_GUI_FRONTEND_SERVICES", state: "classicAPI", successors: [] },
  { key: "DTEL:BUKRS", state: "released", successors: [] },
  { key: "DTEL:GJAHR", state: "released", successors: [] },
  { key: "DTEL:MATNR", state: "released", successors: [] },
  { key: "FUNC:OLD_STYLE_READ", state: "deprecated", successors: [{ key: "CLAS:CL_NEW_STYLE_READ" }] },
  { key: "FUNC:OLD_UNPLANNED", state: "deprecated", successors: [] },
  { key: "TABL:DD03L", state: "notToBeReleasedStable", successors: [] },
  { key: "FUNC:SAP_INTERNAL_NOAPI", state: "noAPI", successors: [] },
];

const catalog: CleanCoreCatalog = (() => {
  const m = new Map(ENTRIES.map((e) => [e.key, e]));
  return { get: (key) => m.get(key), commit: "b59b7b986098db4d7fb385f90ad4a0fca18dfe7d" };
})();
const customer = /^(Z|Y|\/KST\/)/;
const opts = { catalog, customer };

const prog = (source: string, extra: Partial<ObjectVersion> = {}): ObjectVersion => ({
  v: 1,
  source,
  ...extra,
});

const OPEN_ITEMS = `REPORT zr_fi_open_items.
PARAMETERS p_bukrs TYPE bukrs OBLIGATORY.
PARAMETERS p_gjahr TYPE gjahr OBLIGATORY.

START-OF-SELECTION.
  SELECT bukrs, belnr, gjahr, dmbtr
    FROM bseg
    WHERE bukrs = @p_bukrs AND gjahr = @p_gjahr AND koart = 'D'
    INTO TABLE @DATA(lt_items).
  LOOP AT lt_items INTO DATA(ls_item).
    WRITE: / ls_item-belnr, ls_item-dmbtr.
  ENDLOOP.
`;

describe("levels from the Cloudification Repository", () => {
  it("maps each state the way ATC does", () => {
    const of = (key: string) => entryLevel(catalog.get(key));
    expect(of("DDLS:I_PRODUCT")).toEqual({ level: "A", state: "released", reason: "released" });
    expect(of("FUNC:POPUP_TO_CONFIRM")).toEqual({ level: "B", state: "classicAPI", reason: "classic" });
    expect(of("FUNC:OLD_STYLE_READ")).toEqual({ level: "B", state: "deprecated", reason: "deprecated" });
    expect(of("FUNC:OLD_UNPLANNED")).toEqual({ level: "C", state: "deprecated", reason: "deprecated" });
    expect(of("TABL:BSEG")).toEqual({ level: "C", state: "notToBeReleased", reason: "internal" });
    expect(of("TABL:DD03L")).toEqual({ level: "C", state: "notToBeReleasedStable", reason: "internal" });
    expect(of("FUNC:SAP_INTERNAL_NOAPI")).toEqual({ level: "D", state: "noAPI", reason: "not_recommended" });
    expect(of("TABL:NOT_LISTED")).toEqual({ level: "C", state: "unknown", reason: "not_classified" });
  });

  it("takes the worst level", () => {
    expect(worst(["A", "C", "B"])).toBe("C");
    expect(worst(["A", undefined, "D"])).toBe("D");
    expect(worst([])).toBeUndefined();
  });
});

describe("the SAP objects an object uses", () => {
  it("reads BSEG directly: Level C, with the released successor", () => {
    const r = objectCleanCore("PROG:ZR_FI_OPEN_ITEMS", prog(OPEN_ITEMS), opts);
    expect(r.level).toBe("C");
    expect(r.cloud).toBe(false);
    const bseg = r.uses.find((u) => u.object === "TABL:BSEG");
    expect(bseg).toMatchObject({
      name: "BSEG",
      kind: "table",
      line: 7,
      level: "C",
      reason: "internal",
      successors: ["DDLS:I_OPERATIONALACCTGDOCITEM"],
    });
    expect(bseg?.write).toBeUndefined();
    // The data elements of the parameters are released; nothing else is an SAP object.
    expect(r.uses.map((u) => `${u.object}:${u.level}`).sort()).toEqual([
      "DTEL:BUKRS:A",
      "DTEL:GJAHR:A",
      "TABL:BSEG:C",
    ]);
  });

  it("makes a write to an SAP table Level D, and a write to the customer's own table nothing", () => {
    const src = `REPORT zr_fi_fix.
DATA ls_row TYPE zfi_log.
UPDATE bseg SET sgtxt = 'fixed' WHERE bukrs = '1000'.
MODIFY zfi_log FROM ls_row.
DELETE FROM mara WHERE matnr = 'X'.
`;
    const r = objectCleanCore("PROG:ZR_FI_FIX", prog(src), opts);
    expect(r.level).toBe("D");
    const writes = r.uses.filter((u) => u.write).map((u) => [u.object, u.level, u.reason, u.line]);
    expect(writes).toEqual([
      ["TABL:BSEG", "D", "writes_sap_table", 3],
      ["TABL:MARA", "D", "writes_sap_table", 5],
    ]);
    expect(r.uses.some((u) => u.name === "ZFI_LOG" || u.name === "LS_ROW")).toBe(false);
  });

  it("doesn't take a write to an internal table the code declares for a write to an SAP table", () => {
    // abaplint reads MODIFY itab FROM wa and INSERT itab FROM wa as database writes: it can't tell.
    const src = `REPORT zr_fi_fmt.
DATA lt_format TYPE STANDARD TABLE OF string.
DATA ls_format TYPE string.
DATA mara TYPE mara.
START-OF-SELECTION.
  MODIFY lt_format FROM ls_format.
  INSERT lt_format FROM ls_format.
  SELECT SINGLE * FROM mara INTO @mara.
  MODIFY mara FROM mara.
`;
    const r = objectCleanCore("PROG:ZR_FI_FMT", prog(src), opts);
    expect(r.uses.some((u) => u.name === "LT_FORMAT")).toBe(false);
    // A work area named and typed after its table still writes to the table.
    expect(r.uses.filter((u) => u.write).map((u) => [u.object, u.line])).toEqual([["TABL:MARA", 9]]);
  });

  it("knows classic and released APIs, and skips the customer's names, local names and the language", () => {
    const src = `REPORT zr_sd_tools.
TYPES ty_matnr TYPE matnr.
CLASS lcl_helper DEFINITION.
  PUBLIC SECTION.
    CLASS-METHODS go.
ENDCLASS.
CLASS lcl_helper IMPLEMENTATION.
  METHOD go.
    DATA lv_answer TYPE c LENGTH 1.
    DATA lv_text TYPE string.
    DATA(lo_type) = cl_abap_typedescr=>describe_by_name( 'MARA' ).
    CALL FUNCTION 'POPUP_TO_CONFIRM'
      EXPORTING
        text_question = lv_text
      IMPORTING
        answer        = lv_answer.
    CALL FUNCTION 'Z_SD_OWN_MODULE'.
    zcl_sd_pricing=>create( ).
    lcl_helper=>go( ).
  ENDMETHOD.
ENDCLASS.
`;
    const r = objectCleanCore("PROG:ZR_SD_TOOLS", prog(src), opts);
    const got = Object.fromEntries(r.uses.map((u) => [u.object, u.level]));
    expect(got).toEqual({ "DTEL:MATNR": "A", "CLAS:CL_ABAP_TYPEDESCR": "A", "FUNC:POPUP_TO_CONFIRM": "B" });
    expect(r.level).toBe("B");
  });

  it("makes every use that isn't released Level D in an ABAP Cloud object", () => {
    const src = `CLASS zcl_fi_cloud DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS run.
ENDCLASS.
CLASS zcl_fi_cloud IMPLEMENTATION.
  METHOD run.
    SELECT SINGLE companycode FROM i_companycode INTO @DATA(lv_cc).
    SELECT SINGLE bukrs FROM t001 INTO @DATA(lv_old).
  ENDMETHOD.
ENDCLASS.
`;
    const cloud = objectCleanCore(
      "CLAS:ZCL_FI_CLOUD",
      prog(src, { attrs: { languageVersion: "cloud" } }),
      opts,
    );
    expect(cloud.cloud).toBe(true);
    expect(cloud.uses.map((u) => [u.object, u.level, u.reason])).toEqual([
      ["TABL:T001", "D", "not_released_in_cloud"],
      ["DDLS:I_COMPANYCODE", "A", "released"],
    ]);
    const classic = objectCleanCore("CLAS:ZCL_FI_CLOUD", prog(src), opts);
    expect(classic.level).toBe("C");
  });

  it("reads every code file but the unit tests", () => {
    const ver: ObjectVersion = {
      v: 1,
      files: {
        "zcl_x.clas.abap":
          "CLASS zcl_x DEFINITION PUBLIC.\nENDCLASS.\nCLASS zcl_x IMPLEMENTATION.\nENDCLASS.\n",
        "zcl_x.clas.locals_imp.abap":
          "CLASS lcl_y DEFINITION.\n  PUBLIC SECTION.\n    METHODS m.\nENDCLASS.\nCLASS lcl_y IMPLEMENTATION.\n  METHOD m.\n    SELECT SINGLE matnr FROM mara INTO @DATA(lv).\n  ENDMETHOD.\nENDCLASS.\n",
        "zcl_x.clas.testclasses.abap":
          "CLASS ltc DEFINITION FOR TESTING.\n  PRIVATE SECTION.\n    METHODS t FOR TESTING.\nENDCLASS.\nCLASS ltc IMPLEMENTATION.\n  METHOD t.\n    DELETE FROM bseg.\n  ENDMETHOD.\nENDCLASS.\n",
        "zcl_x.clas.xml": "<xml/>",
      },
    };
    expect(codeFiles(ver).map(([f]) => f)).toEqual(["zcl_x.clas.abap", "zcl_x.clas.locals_imp.abap"]);
    const r = objectCleanCore("CLAS:ZCL_X", ver, opts);
    expect(r.uses.map((u) => [u.object, u.file, u.line])).toEqual([
      ["TABL:MARA", "zcl_x.clas.locals_imp.abap", 7],
    ]);
  });

  it("finds the uses a new version adds", () => {
    const v1 = objectCleanCore("PROG:ZR_FI_OPEN_ITEMS", prog(OPEN_ITEMS), opts);
    const v2src = OPEN_ITEMS.replace(
      "  LOOP AT",
      "  UPDATE bseg SET sgtxt = 'seen' WHERE bukrs = @p_bukrs.\n  LOOP AT",
    );
    const v2 = objectCleanCore("PROG:ZR_FI_OPEN_ITEMS", { v: 2, source: v2src }, opts);
    const added = introducedUses(v1, v2);
    expect(added.map(useId)).toEqual(["TABL:BSEG|w"]);
    expect(added[0]?.level).toBe("D");
    expect(introducedUses(undefined, v1).length).toBe(v1.uses.length);
    // Moving to ABAP Cloud makes the old uses new: they're Level D now.
    const cloud = objectCleanCore(
      "PROG:ZR_FI_OPEN_ITEMS",
      prog(OPEN_ITEMS, { attrs: { languageVersion: "cloud" } }),
      opts,
    );
    expect(introducedUses(v1, cloud).map(useId)).toEqual(["TABL:BSEG|r"]);
  });

  it("rolls levels up", () => {
    expect(rollup([{ level: "A" }, { level: "C" }, { level: null }, { level: "C" }])).toEqual({
      level: "C",
      counts: { A: 1, B: 0, C: 2, D: 0 },
      objects: 4,
      none: 1,
    });
    expect(rollup([]).level).toBeNull();
  });
});

describe("the rule fix for a read of an SAP table", () => {
  it("reads the released successor view and keeps each column's old name", () => {
    const fix = ruleFix(OPEN_ITEMS, "TABL:BSEG");
    if (!("after" in fix)) throw new Error(fix.declined);
    expect(fix.view).toBe("DDLS:I_OPERATIONALACCTGDOCITEM");
    expect(fix.statements).toBe(1);
    expect(fix.after.split("\n").slice(5, 9)).toEqual([
      "  SELECT CompanyCode AS bukrs, AccountingDocument AS belnr, FiscalYear AS gjahr, AmountInCompanyCodeCurrency AS dmbtr",
      "    FROM i_operationalacctgdocitem",
      "    WHERE CompanyCode = @p_bukrs AND FiscalYear = @p_gjahr AND FinancialAccountType = 'D'",
      "    INTO TABLE @DATA(lt_items).",
    ]);
    // The code that reads the result is unchanged.
    expect(fix.after.split("\n").slice(9)).toEqual(OPEN_ITEMS.split("\n").slice(9));
    const after = objectCleanCore("PROG:ZR_FI_OPEN_ITEMS", { v: 2, source: fix.after }, opts);
    expect(after.uses.find((u) => u.object === "TABL:BSEG")).toBeUndefined();
    expect(after.level).toBe("A");
  });

  it("rewrites qualified columns, the FIELDS form and statements that alias the table", () => {
    const src = `REPORT zr_x.
SELECT SINGLE b~kunnr FROM bseg AS b WHERE b~belnr = '1' INTO @DATA(lv_kunnr).
SELECT FROM bseg FIELDS bukrs, belnr WHERE gjahr = '2026' ORDER BY belnr INTO TABLE @DATA(lt).
`;
    const fix = ruleFix(src, "TABL:BSEG");
    if (!("after" in fix)) throw new Error(fix.declined);
    expect(fix.after.split("\n").slice(1, 3)).toEqual([
      "SELECT SINGLE b~Customer AS kunnr FROM i_operationalacctgdocitem AS b WHERE b~AccountingDocument = '1' INTO @DATA(lv_kunnr).",
      "SELECT FROM i_operationalacctgdocitem FIELDS CompanyCode AS bukrs, AccountingDocument AS belnr WHERE FiscalYear = '2026' ORDER BY AccountingDocument INTO TABLE @DATA(lt).",
    ]);
  });

  it("declines what it can't rewrite safely", () => {
    const declined = (src: string, table = "TABL:BSEG") => {
      const r = ruleFix(src, table);
      return "declined" in r ? r.declined : "rewrote";
    };
    expect(declined("SELECT * FROM bseg INTO TABLE @DATA(lt).")).toMatch(/every column/);
    expect(
      declined(
        "SELECT a~belnr, b~name1 FROM bseg AS a INNER JOIN kna1 AS b ON b~kunnr = a~kunnr INTO TABLE @DATA(lt).",
      ),
    ).toMatch(/join/);
    expect(declined("SELECT bukrs FROM bseg INTO TABLE lt WHERE belnr = lv.")).toMatch(/old SQL/);
    expect(declined("SELECT bukrs, xref1 FROM bseg INTO TABLE @DATA(lt).")).toMatch(
      /no mapping for BSEG-XREF1/,
    );
    expect(declined("SELECT bukrs FROM bseg INTO TABLE @DATA(lt).", "TABL:VBAP")).toMatch(/no field mapping/);
    expect(declined("REPORT zr_x.\nWRITE 'no SQL'.")).toMatch(/doesn't read BSEG/);
  });
});

describe("patches", () => {
  it("applies line edits only where the code is what they expect", () => {
    const src = "a\nb\nc\nd";
    expect(
      applyLineEdits(src, [
        { line: 2, old: ["b"], new: ["B", "B2"] },
        { line: 4, old: [" d "], new: [] },
      ]),
    ).toEqual({
      after: "a\nB\nB2\nc",
    });
    expect(applyLineEdits(src, [{ line: 2, old: ["x"], new: ["y"] }])).toEqual({
      declined: "the patch expects other code at line 2",
    });
    expect(applyLineEdits(src, [{ line: 9, old: ["x"], new: [] }])).toMatchObject({
      declined: /isn't there/,
    });
    expect(
      applyLineEdits(src, [
        { line: 1, old: ["a", "b"], new: [] },
        { line: 2, old: ["b"], new: [] },
      ]),
    ).toEqual({ declined: "the patch's edits overlap" });
  });

  it("passes a patch abaplint finds nothing new in, and fails one that breaks the code", () => {
    const L = landscape([
      obj("PROG:ZR_FI_OPEN_ITEMS", [{ v: 1, source: OPEN_ITEMS, attrs: { programType: "executable" } }]),
    ]);
    const idx = new LandscapeIndex(L);
    const state = stateFiles(idx, new Map([["PROG:ZR_FI_OPEN_ITEMS", 1]]));
    const check = {
      version: abapVersion(L.systems[0]?.components),
      errorNamespace: errorNamespaceFor(customer),
    };
    const fix = ruleFix(OPEN_ITEMS, "TABL:BSEG");
    if (!("after" in fix)) throw new Error(fix.declined);
    const good = checkPatch(state, "PROG:ZR_FI_OPEN_ITEMS", "zr_fi_open_items.prog.abap", fix.after, check);
    expect(good).toMatchObject({ passed: true, newIssues: [] });
    expect(good.checked).toBeGreaterThan(0);
    const broken = fix.after.replace("ENDLOOP.", "ENDLOOP");
    const bad = checkPatch(state, "PROG:ZR_FI_OPEN_ITEMS", "zr_fi_open_items.prog.abap", broken, check);
    expect(bad.passed).toBe(false);
    expect(bad.newIssues.length).toBeGreaterThan(0);
    expect(checkPatch(state, "PROG:ZR_OTHER", "zr_other.prog.abap", fix.after, check)).toMatchObject({
      passed: false,
      reason: "zr_other.prog.abap isn't in the target",
    });
  });
});

describe("SARIF", () => {
  it("reports each use below Level A with its rule, place and successors", () => {
    const r = objectCleanCore("PROG:ZR_FI_OPEN_ITEMS", prog(OPEN_ITEMS), opts);
    const log = cleanCoreSarif([r], { version: "0.10.0", catalogCommit: catalog.commit });
    expect(log.version).toBe("2.1.0");
    const run = log.runs[0];
    if (!run) throw new Error("no run");
    expect(run.tool.driver.name).toBe("TRiage clean core");
    expect(run.results).toHaveLength(1);
    const res = run.results[0];
    expect(res).toMatchObject({
      ruleId: "TRIAGE-CC-C1",
      level: "warning",
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "src/zr_fi_open_items.prog.abap" },
            region: { startLine: 7 },
          },
          logicalLocations: [{ fullyQualifiedName: "PROG:ZR_FI_OPEN_ITEMS" }],
        },
      ],
      partialFingerprints: { triageUse: "PROG:ZR_FI_OPEN_ITEMS|TABL:BSEG|r" },
      properties: { level: "C", sapObject: "TABL:BSEG", successors: ["DDLS:I_OPERATIONALACCTGDOCITEM"] },
    });
    expect(res?.message.text).toContain("Successor: DDLS:I_OPERATIONALACCTGDOCITEM");
    // Every result names a rule that exists, at its index.
    for (const x of run.results) expect(run.tool.driver.rules[x.ruleIndex]?.id).toBe(x.ruleId);
    expect(run.properties).toEqual({
      cloudificationRepository: {
        url: "https://github.com/SAP/abap-atc-cr-cv-s4hc",
        commit: "b59b7b986098db4d7fb385f90ad4a0fca18dfe7d",
      },
    });
  });

  it("maps D to error and B to note, and names abapGit files", () => {
    const src = "REPORT zr_y.\nUPDATE bseg SET sgtxt = 'x'.\nCALL FUNCTION 'POPUP_TO_CONFIRM'.\n";
    const log = cleanCoreSarif([objectCleanCore("PROG:ZR_Y", prog(src), opts)], { version: "0.10.0" });
    expect(log.runs[0]?.results.map((x) => [x.ruleId, x.level])).toEqual([
      ["TRIAGE-CC-D2", "error"],
      ["TRIAGE-CC-B1", "note"],
    ]);
    expect(abapGitUri("CLAS:/KST/CL_X", undefined)).toBe("src/#kst#cl_x.clas.abap");
    expect(abapGitUri("CLAS:ZCL_X", "zcl_x.clas.locals_imp.abap")).toBe("src/zcl_x.clas.locals_imp.abap");
  });
});

describe("the trend", () => {
  it("counts each level month by month as the system imports", () => {
    const READS_MARA = "REPORT zr_a.\nSELECT SINGLE matnr FROM mara INTO @DATA(lv).\n";
    const WRITES_BSEG = "REPORT zr_a.\nUPDATE bseg SET sgtxt = 'x'.\n";
    const CLEAN = "REPORT zr_b.\nWRITE 'hello'.\n";
    const L = landscape(
      [
        obj("PROG:ZR_A", [
          { v: 1, source: READS_MARA },
          { v: 2, source: WRITES_BSEG, transport: "K4DK900301" },
          { v: 3, source: CLEAN, transport: "K4DK900302" },
        ]),
        obj("PROG:ZR_B", [{ v: 1, source: CLEAN, transport: "K4DK900300" }]),
      ],
      [
        tr("K4DK900300", [mod("PROG:ZR_B", 1)], { imported: { K4P: { rc: 0, at: "2026-10-03T10:00:00Z" } } }),
        tr("K4DK900301", [mod("PROG:ZR_A", 2)], { imported: { K4P: { rc: 0, at: "2026-11-12T10:00:00Z" } } }),
        tr("K4DK900302", [mod("PROG:ZR_A", 3)], { imported: { K4P: { rc: 4, at: "2026-12-01T10:00:00Z" } } }),
      ],
    );
    const idx = new LandscapeIndex(L);
    const level = (key: string, v: number) => objectCleanCore(key, idx.version(key, v), opts).level;
    const points = levelTrend(L, "K4P", { level });
    expect(points.map((p) => [p.month, p.counts, p.none, p.objects, p.imports])).toEqual([
      ["2026-10", { A: 0, B: 0, C: 1, D: 0 }, 1, 2, 1],
      ["2026-11", { A: 0, B: 0, C: 0, D: 1 }, 1, 2, 1],
      ["2026-12", { A: 0, B: 0, C: 0, D: 0 }, 2, 2, 1],
    ]);
    expect(levelTrend(L, "K4P", { level, months: 1 }).map((p) => p.month)).toEqual(["2026-12"]);
    expect(levelTrend(L, "K4P", { level, include: (k) => k === "PROG:ZR_B" }).map((p) => p.none)).toEqual([
      1, 1, 1,
    ]);
  });
});
