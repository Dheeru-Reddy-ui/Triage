import { describe, expect, it } from "vitest";
import {
  analyze,
  applyEdits,
  inArgumentList,
  methodRefs,
  namedArgs,
  renameTokens,
} from "../src/mutation/abap";
import { generateM } from "../src/mutation/generate";
import { OPERATORS, type OpId } from "../src/mutation/operators";
import { Snapshot, type SnapshotObject } from "../src/mutation/snapshot";
import { evaluateCase, rulesEngine } from "../src/run/gate-eval";

/** Set M's operators on a two-object repository whose every line is known. */

const CLASS = `CLASS zcl_mut_a DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS do_it
      IMPORTING iv_count TYPE i
      RETURNING VALUE(rv_total) TYPE i.
    METHODS run.
  PROTECTED SECTION.
  PRIVATE SECTION.
    DATA mv_total TYPE i.
ENDCLASS.

CLASS zcl_mut_a IMPLEMENTATION.
  METHOD do_it.
    DATA lv_sum TYPE i.
    DO iv_count TIMES.
      lv_sum = lv_sum + sy-index.
    ENDDO.
    rv_total = lv_sum.
  ENDMETHOD.

  METHOD run.
    DATA lt_numbers TYPE STANDARD TABLE OF i WITH DEFAULT KEY.
    DATA lv_number TYPE i.
    APPEND 3 TO lt_numbers.
    LOOP AT lt_numbers INTO lv_number.
      mv_total = mv_total + do_it( iv_count = lv_number ).
    ENDLOOP.
  ENDMETHOD.
ENDCLASS.
`;

const PROGRAM = `REPORT zr_mut_b.

START-OF-SELECTION.
  PERFORM main.

FORM main.
  DATA lo_a TYPE REF TO zcl_mut_a.
  DATA lv_total TYPE i.
  CREATE OBJECT lo_a.
  lv_total = lo_a->do_it( iv_count = 2 ).
  WRITE / lv_total.
ENDFORM.
`;

const xml = (serializer: string, values: string) => `<?xml version="1.0" encoding="utf-8"?>
<abapGit version="v1.0.0" serializer="${serializer}" serializer_version="v1.0.0">
 <asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
  <asx:values>
${values}
  </asx:values>
 </asx:abap>
</abapGit>
`;

function snapshot(): Snapshot {
  const objects: SnapshotObject[] = [
    {
      key: "CLAS:ZCL_MUT_A",
      type: "CLAS",
      name: "ZCL_MUT_A",
      package: "ZMUT",
      version: {
        v: 1,
        files: {
          "zcl_mut_a.clas.abap": CLASS,
          "zcl_mut_a.clas.xml": xml(
            "LCL_OBJECT_CLAS",
            "   <VSEOCLASS>\n    <CLSNAME>ZCL_MUT_A</CLSNAME>\n    <LANGU>E</LANGU>\n    <STATE>1</STATE>\n   </VSEOCLASS>",
          ),
        },
      },
    },
    {
      key: "PROG:ZR_MUT_B",
      type: "PROG",
      name: "ZR_MUT_B",
      package: "ZMUT",
      version: {
        v: 1,
        files: {
          "zr_mut_b.prog.abap": PROGRAM,
          "zr_mut_b.prog.xml": xml(
            "LCL_OBJECT_PROG",
            "   <PROGDIR>\n    <NAME>ZR_MUT_B</NAME>\n    <SUBC>1</SUBC>\n   </PROGDIR>",
          ),
        },
      },
    },
  ];
  return new Snapshot("test", objects);
}

describe("ABAP places for mutations", () => {
  const src = analyze(CLASS);

  it("finds bodies, loops, sections and method declarations with their parameters", () => {
    expect(src.unknown).toBe(0);
    expect(src.bodies.map((b) => `${b.kind} ${b.name} ${b.start}-${b.end}`)).toEqual([
      "METHOD DO_IT 13-19",
      "METHOD RUN 21-28",
    ]);
    expect(src.loops.map((l) => `${l.kind} ${l.start}-${l.end} in ${l.body.name}`)).toEqual([
      "Do 15-17 in DO_IT",
      "Loop 25-27 in RUN",
    ]);
    expect(src.sections).toEqual({ PUBLIC: 2, PROTECTED: 7, PRIVATE: 8 });
    expect(src.definitionEnd).toBe(10);
    expect(src.implementationEnd).toBe(29);
    expect(src.decls.map((d) => `${d.name} ${d.start}-${d.end} ${d.section}`)).toEqual([
      "DO_IT 3-5 PUBLIC",
      "RUN 6-6 PUBLIC",
    ]);
    expect(src.decls[0]?.params.map((p) => `${p.section} ${p.name} ${p.type}`)).toEqual([
      "IMPORTING IV_COUNT I",
      "RETURNING RV_TOTAL I",
    ]);
  });

  it("maps rows across inserts and removals", () => {
    const { text, rowOf } = applyEdits(src, [
      { before: 13, lines: ['  " a', '  " b'] },
      { remove: { from: 21, to: 28 } },
    ]);
    expect(rowOf(12)).toBe(12);
    expect(rowOf(13)).toBe(15);
    expect(rowOf(21)).toBeUndefined();
    expect(rowOf(29)).toBe(23);
    expect(text.split("\n")[12]).toBe('  " a');
  });

  it("finds references to a method and the parameters passed by name", () => {
    expect(methodRefs(src, "DO_IT", true).map((r) => r.row)).toEqual([26]);
    expect(methodRefs(analyze(PROGRAM), "DO_IT", false).map((r) => r.row)).toEqual([10]);
    expect(namedArgs(analyze(PROGRAM), "DO_IT", "IV_COUNT").map((r) => r.row)).toEqual([10]);
  });

  it("renames identifiers but not components or other objects' attributes", () => {
    const code = analyze(`FORM f.
  DATA lv_x TYPE i.
  DATA ls_s TYPE zs.
  lv_x = ls_s-lv_x + lo_o->lv_x.
  WRITE 'lv_x'.
ENDFORM.
`);
    const r = renameTokens(code, "LV_X", "LV_Y", () => true);
    expect(r.count).toBe(2);
    expect(r.text).toContain("DATA lv_y TYPE i.");
    expect(r.text).toContain("lv_y = ls_s-lv_x + lo_o->lv_x.");
    expect(r.text).toContain("WRITE 'lv_x'.");
  });
});

describe("renaming a local (regressions from set M)", () => {
  const src = analyze(
    [
      "REPORT zr_x.",
      "DATA lv_start TYPE i.",
      "DATA lv_end TYPE i.",
      "DATA lv_len TYPE i.",
      "lv_len = lv_end - lv_start.",
      "ls_r-start = lv_start.",
      "zcl_x=>log( lv_start = lv_start ).",
    ].join("\n"),
  );

  it("renames the operand of a subtraction, not only an attached component (M-H1-055)", () => {
    const r = renameTokens(src, "LV_START", "LV_START_RN", () => true);
    expect(r.text.split("\n")[4]).toBe("lv_len = lv_end - lv_start_rn.");
    expect(r.text.split("\n")[5]).toBe("ls_r-start = lv_start_rn.");
  });

  it("tells a formal parameter from the local passed to it (M-H1-032)", () => {
    const call = src.stmts.find((s) => s.tokens[0]?.upper === "ZCL_X") as (typeof src.stmts)[number];
    const at = call.tokens.map((t, i) => (t.upper === "LV_START" ? inArgumentList(call, i) : undefined));
    expect(at.filter((x) => x !== undefined)).toEqual([true, false]);
  });
});

describe("mutation operators on a known repository", () => {
  const run = (op: OpId) => {
    const { cases } = generateM([snapshot()], { perOperator: 1, ops: [op] });
    expect(cases).toHaveLength(1);
    return cases[0] as (typeof cases)[number];
  };

  it("labels a deleted method with every caller that breaks, by construction", () => {
    const c = run("delete_called_method");
    expect(c.mutation.site).toEqual({ object: "CLAS:ZCL_MUT_A", at: "DO_IT" });
    // A caller in the changed class is an unresolved reference too; outside it only the syntax check sees it.
    expect(c.scenario.expected.findings).toEqual([
      {
        check: ["syntax_target", "missing_dependency"],
        severity: "BLOCK",
        object: "CLAS:ZCL_MUT_A",
        line: [16],
        ref: undefined,
      },
      { check: "syntax_target", severity: "BLOCK", object: "PROG:ZR_MUT_B", line: [10], ref: undefined },
    ]);
    const text = c.mutation.changes[0]?.version?.files?.["zcl_mut_a.clas.abap"] ?? "";
    expect(text).not.toMatch(/METHOD do_it\.|METHODS do_it/);
    expect(text.split("\n")[15]).toContain("do_it( iv_count = lv_number )");
  });

  it("puts code-rule mutations on the line it inserted", () => {
    const loop = run("select_in_loop");
    const lines = (
      loop.mutation.changes[0]?.version?.files?.[
        loop.mutation.site.object === "CLAS:ZCL_MUT_A" ? "zcl_mut_a.clas.abap" : "zr_mut_b.prog.abap"
      ] ?? ""
    ).split("\n");
    const line = loop.scenario.expected.findings[0]?.line as number;
    expect(lines[line - 1]?.trim()).toBe(
      "SELECT SINGLE mandt FROM t000 INTO lv_trg_mandt WHERE mandt = sy-mandt.",
    );
  });

  it.each(
    Object.keys(OPERATORS).filter(
      (op) => !["drop_read_field", "shrink_data_element", "dynamic_where"].includes(op),
    ) as OpId[],
  )(
    "%s: the gate's decision matches the label",
    (op) => {
      const c = run(op);
      const r = evaluateCase(c.scenario, rulesEngine);
      expect({ id: c.scenario.id, predicted: r.predicted, missing: r.missing, error: r.error }).toEqual({
        id: c.scenario.id,
        predicted: c.scenario.expected.decision,
        missing: [],
        error: undefined,
      });
    },
    60_000,
  );
});
