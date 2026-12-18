import { Version } from "@abaplint/core";
import { describe, expect, it } from "vitest";
import {
  type AbapIssue,
  AbapWorkspace,
  checkFiles,
  codeOnly,
  compareStates,
  definitionPart,
  errorNamespaceFor,
  stateFiles,
  statesParsed,
  type WorkspaceFile,
  workspaceFor,
  workspaceForAsync,
} from "../src/abap/workspace";
import { LandscapeIndex } from "../src/model/landscape";
import { landscape, obj } from "./support/build";

const opts = { version: Version.v757, errorNamespace: errorNamespaceFor(/^(Z|Y)/) };

function file(name: string, content: string): WorkspaceFile {
  const [stem, type] = name.split(".") as [string, string];
  const key = `${type.toUpperCase()}:${stem.toUpperCase()}`;
  return { name, content, key, rowOffset: 0 };
}

const clas = (name: string, def: string, impl = "") =>
  file(
    `${name}.clas.abap`,
    `CLASS ${name} DEFINITION PUBLIC CREATE PUBLIC.\n  PUBLIC SECTION.\n${def}\nENDCLASS.\nCLASS ${name} IMPLEMENTATION.\n${impl}\nENDCLASS.`,
  );
const intf = (name: string, body: string) =>
  file(`${name}.intf.abap`, `INTERFACE ${name} PUBLIC.\n${body}\nENDINTERFACE.`);
const prog = (name: string, body: string) => file(`${name}.prog.abap`, `REPORT ${name}.\n${body}`);
const dtel = (name: string, type: string, length: number) =>
  file(
    `${name}.dtel.xml`,
    `<?xml version="1.0" encoding="utf-8"?><abapGit version="v1.0.0" serializer="LCL_OBJECT_DTEL" serializer_version="v1.0.0"><asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0"><asx:values><DD04V><ROLLNAME>${name.toUpperCase()}</ROLLNAME><DDLANGUAGE>E</DDLANGUAGE><DATATYPE>${type}</DATATYPE><LENG>${String(length).padStart(6, "0")}</LENG><DECIMALS>000000</DECIMALS><DDTEXT>${name}</DDTEXT><REFKIND>D</REFKIND></DD04V></asx:values></asx:abap></abapGit>`,
  );

/** What the full check says a change introduces: after minus before, by fingerprint. */
function introduced(before: readonly AbapIssue[], after: readonly AbapIssue[]): string[] {
  const left = new Map<string, number>();
  for (const i of before) left.set(i.fingerprint, (left.get(i.fingerprint) ?? 0) + 1);
  const out: string[] = [];
  for (const i of after) {
    const n = left.get(i.fingerprint) ?? 0;
    if (n > 0) left.set(i.fingerprint, n - 1);
    else out.push(`${i.fingerprint}|${i.row ?? ""}`);
  }
  return out.sort();
}

function both(before: WorkspaceFile[], after: WorkspaceFile[]) {
  const ws = new AbapWorkspace(before, opts);
  const r = ws.compare(after);
  return {
    incremental: introduced(r.before, r.after),
    full: introduced(checkFiles(before, opts), checkFiles(after, opts)),
    checked: r.checked,
    ws,
  };
}

describe("code and definitions", () => {
  it("drops comments and literal text, keeps string templates", () => {
    expect(
      codeOnly(`* zcl_a in a comment\nDATA(x) = 'zcl_b'. " zcl_c\nx = |{ zcl_d=>c }|.\nx = \`zcl_e\`.`),
    ).toBe("\nDATA(x) =  . \nx =  { zcl_d=>c }.\nx =  .");
  });

  it("takes a class's definition section and a function group's signatures", () => {
    const src =
      "CLASS zcl_a DEFINITION PUBLIC.\n  DATA x TYPE zdtel.\nENDCLASS.\nCLASS zcl_a IMPLEMENTATION.\n  METHOD m. zcl_b=>run( ). ENDMETHOD.\nENDCLASS.";
    expect(definitionPart("CLAS", "zcl_a.clas.abap", src)).toContain("zdtel");
    expect(definitionPart("CLAS", "zcl_a.clas.abap", src)).not.toContain("zcl_b");
    expect(definitionPart("CLAS", "zcl_a.clas.locals_imp.abap", "zcl_b")).toBe("");
    expect(definitionPart("CLAS", "zcl_a.clas.locals_def.abap", "zcl_b")).toBe("zcl_b");
    expect(definitionPart("FUGR", "zgrp.fugr.xml", "<x/>")).toBe("<x/>");
    expect(definitionPart("FUGR", "zgrp.fugr.z_fm.abap", "zcl_b")).toBe("");
    expect(definitionPart("INTF", "zif_a.intf.abap", "zcl_b")).toBe("zcl_b");
  });
});

describe("incremental review", () => {
  const util = clas("zcl_util", "    CLASS-METHODS run IMPORTING iv TYPE i.", "  METHOD run. ENDMETHOD.");

  it("finds what a removed method breaks in a direct user", () => {
    const user = clas("zcl_user", "    METHODS go.", "  METHOD go. zcl_util=>run( 1 ). ENDMETHOD.");
    const r = both(
      [util, user],
      [clas("zcl_util", "    CLASS-METHODS other.", "  METHOD other. ENDMETHOD."), user],
    );
    expect(r.full.length).toBeGreaterThan(0);
    expect(r.incremental).toEqual(r.full);
  });

  it("follows definitions transitively: data element, interface, class, program", () => {
    const de = dtel("zde_amount", "INT4", 10);
    const itf = intf("zif_amounts", "  TYPES ty_amount TYPE zde_amount.");
    const cls = clas(
      "zcl_amounts",
      "    INTERFACES zif_amounts.\n    CLASS-METHODS get RETURNING VALUE(r) TYPE zif_amounts=>ty_amount.",
      "  METHOD get. r = 1. ENDMETHOD.",
    );
    const p = prog("zamounts", "DATA lv TYPE i.\nlv = zcl_amounts=>get( ) + 1.");
    const r = both([de, itf, cls, p], [dtel("zde_amount", "CHAR", 10), itf, cls, p]);
    expect(r.incremental).toEqual(r.full);
    expect(r.checked).toBe(4);
  });

  it("re-checks implementation-only users but not their users", () => {
    const user = clas("zcl_user", "    CLASS-METHODS go.", "  METHOD go. zcl_util=>run( 1 ). ENDMETHOD.");
    const caller = prog("zcaller", "zcl_user=>go( ).");
    const r = both(
      [util, user, caller],
      [
        clas("zcl_util", "    CLASS-METHODS run IMPORTING iv TYPE string.", "  METHOD run. ENDMETHOD."),
        user,
        caller,
      ],
    );
    expect(r.incremental).toEqual(r.full);
    expect(r.checked).toBe(2);
  });

  it("ignores names in comments and string literals", () => {
    const quiet = prog("zquiet", "* calls zcl_util=>run\nDATA(lv) = 'zcl_util'.");
    const r = both(
      [util, quiet],
      [clas("zcl_util", "    CLASS-METHODS run.", "  METHOD run. ENDMETHOD."), quiet],
    );
    expect(r.checked).toBe(1);
    expect(r.incremental).toEqual(r.full);
  });

  it("finds errors in callers of a function module the change adds to a group", () => {
    const top = file("zgrp.fugr.lzgrptop.abap", "FUNCTION-POOL zgrp.");
    const main = file("zgrp.fugr.saplzgrp.abap", "INCLUDE lzgrptop.");
    const fugrXml = (fms: string[]) =>
      file(
        "zgrp.fugr.xml",
        `<?xml version="1.0" encoding="utf-8"?><abapGit version="v1.0.0" serializer="LCL_OBJECT_FUGR" serializer_version="v1.0.0"><asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0"><asx:values><AREAT>Group</AREAT><INCLUDES><SOBJ_NAME>LZGRPTOP</SOBJ_NAME><SOBJ_NAME>SAPLZGRP</SOBJ_NAME></INCLUDES><FUNCTIONS>${fms
          .map(
            (n) =>
              `<item><FUNCNAME>${n.toUpperCase()}</FUNCNAME><SHORT_TEXT>x</SHORT_TEXT><IMPORT><RSIMP><PARAMETER>IV_ID</PARAMETER><TYP>I</TYP></RSIMP></IMPORT></item>`,
          )
          .join("")}</FUNCTIONS></asx:values></asx:abap></abapGit>`,
      );
    const fm = (n: string) => file(`zgrp.fugr.${n}.abap`, `FUNCTION ${n}.\nENDFUNCTION.`);
    const caller = prog("zcaller", "CALL FUNCTION 'Z_NEW' EXPORTING iv_wrong = 1.");
    const r = both(
      [fugrXml(["z_old"]), top, main, fm("z_old"), caller],
      [fugrXml(["z_old", "z_new"]), top, main, fm("z_old"), fm("z_new"), caller],
    );
    expect(r.incremental).toEqual(r.full);
  });

  it("puts the state back: the workspace reports the same issues as before the review", () => {
    const user = clas("zcl_user", "    METHODS go.", "  METHOD go. zcl_util=>run( 1 ). ENDMETHOD.");
    const ws = new AbapWorkspace([util, user], opts);
    const first = ws.allIssues();
    ws.compare([clas("zcl_util", "    CLASS-METHODS other.", "  METHOD other. ENDMETHOD."), user]);
    ws.compare([util]);
    expect(new AbapWorkspace([util, user], opts).allIssues()).toEqual(first);
    expect(ws.allIssues()).toEqual(first);
    // A second review against the same state sees the change again.
    const again = ws.compare([
      clas("zcl_util", "    CLASS-METHODS other.", "  METHOD other. ENDMETHOD."),
      user,
    ]);
    expect(introduced(again.before, again.after).length).toBeGreaterThan(0);
  });

  it("parses asynchronously to the same workspace, once per state", async () => {
    const user = clas("zcl_user", "    METHODS go.", "  METHOD go. zcl_util=>run( 1 ). ENDMETHOD.");
    const files = [util, user, prog("zasync", "")];
    const [a, b] = await Promise.all([workspaceForAsync(files, opts), workspaceForAsync(files, opts)]);
    expect(a).toBe(b);
    expect(workspaceFor(files, opts)).toBe(a);
    expect(a.allIssues()).toEqual(new AbapWorkspace(files, opts).allIssues());
    const change = [clas("zcl_util", "    CLASS-METHODS other.", "  METHOD other. ENDMETHOD."), user];
    const r = a.compare(change);
    expect(introduced(r.before, r.after)).toEqual(
      introduced(checkFiles(files, opts), checkFiles(change, opts)),
    );
  });

  it("shares one workspace per state and keeps the last three", () => {
    const a = workspaceFor([util], opts);
    expect(workspaceFor([{ ...util }], opts)).toBe(a);
    workspaceFor([prog("zp1", "")], opts);
    workspaceFor([prog("zp2", "")], opts);
    workspaceFor([prog("zp3", "")], opts);
    expect(workspaceFor([util], opts)).not.toBe(a);
  });
});

describe("states a few changes from a parsed one", () => {
  const util = clas("zcl_util", "    CLASS-METHODS run IMPORTING iv TYPE i.", "  METHOD run. ENDMETHOD.");
  const user = clas("zcl_user", "    CLASS-METHODS go.", "  METHOD go. zcl_util=>run( 1 ). ENDMETHOD.");
  const caller = prog("zcaller", "zcl_user=>go( ).");
  const base = [util, user, caller];
  // A release of two changes: the first adds a method, the second calls it and breaks the old signature.
  const first = clas(
    "zcl_util",
    "    CLASS-METHODS run IMPORTING iv TYPE i.\n    CLASS-METHODS more.",
    "  METHOD run. ENDMETHOD.\n  METHOD more. ENDMETHOD.",
  );
  const second = clas("zcl_util", "    CLASS-METHODS more.", "  METHOD more. ENDMETHOD.");
  const prev = [first, user, caller];
  const next = [second, user, caller, prog("znew", "zcl_util=>more( ).")];

  it("checks a later import against the parsed state exactly as a full check would", () => {
    const ws = new AbapWorkspace(base, opts);
    const r = ws.compareBetween(prev, next);
    const full = introduced(checkFiles(prev, opts), checkFiles(next, opts));
    expect(full.length).toBeGreaterThan(0);
    expect(introduced(r.before, r.after)).toEqual(full);
    // The workspace is back in its own state.
    expect(ws.allIssues()).toEqual(new AbapWorkspace(base, opts).allIssues());
  });

  it("reports nothing new when the later import changes nothing the check sees", () => {
    const ws = new AbapWorkspace(base, opts);
    const r = ws.compareBetween(prev, prev);
    expect(introduced(r.before, r.after)).toEqual([]);
  });

  it("checks only what the later import can alter, not what the earlier ones affected", () => {
    const other = clas("zcl_other", "    CLASS-METHODS ping.", "  METHOD ping. ENDMETHOD.");
    const otherUser = prog("zother_user", "zcl_other=>ping( ).");
    const start = [...base, other, otherUser];
    const ws = new AbapWorkspace(start, opts);
    // The earlier import changes ZCL_OTHER, which ZOTHER_USER uses; the later one changes ZCALLER.
    const changedOther = clas(
      "zcl_other",
      "    CLASS-METHODS ping.\n    CLASS-METHODS pong.",
      "  METHOD ping. ENDMETHOD.\n  METHOD pong. ENDMETHOD.",
    );
    const prevState = [util, user, caller, changedOther, otherUser];
    const nextState = [
      util,
      user,
      prog("zcaller", "zcl_user=>go( ).\nzcl_util=>run( 2 )."),
      changedOther,
      otherUser,
    ];
    const r = ws.compareBetween(prevState, nextState);
    // ZCALLER and ZCL_OTHER, not ZOTHER_USER: its issues are the same in both states.
    expect(r.checked).toBe(2);
    expect(introduced(r.before, r.after)).toEqual(
      introduced(checkFiles(prevState, opts), checkFiles(nextState, opts)),
    );
  });

  it("checks what an earlier import added against what the later one changes", () => {
    const ws = new AbapWorkspace(base, opts);
    // The earlier import adds a program that calls RUN; the later one takes RUN away.
    const added = prog("zadded", "zcl_util=>run( 1 ).");
    const r = ws.compareBetween([...base, added], [second, user, caller, added]);
    const full = introduced(
      checkFiles([...base, added], opts),
      checkFiles([second, user, caller, added], opts),
    );
    expect(full.some((i) => i.includes("ZADDED"))).toBe(true);
    expect(introduced(r.before, r.after)).toEqual(full);
  });

  it("uses a parsed state close by instead of parsing another", () => {
    const parsed = workspaceFor(base, opts);
    const parses = statesParsed();
    const r = compareStates(prev, next, opts);
    expect(introduced(r.before, r.after)).toEqual(introduced(checkFiles(prev, opts), checkFiles(next, opts)));
    expect(statesParsed()).toBe(parses);
    expect(workspaceFor(base, opts)).toBe(parsed);
  });
});

describe("function groups with their own files", () => {
  it("adds the modules to the group's own frame instead of a synthesized one", () => {
    const L = landscape([
      obj("FUGR:ZGRP", [
        {
          v: 1,
          files: {
            "zgrp.fugr.xml": "<real/>",
            "zgrp.fugr.lzgrptop.abap": "FUNCTION-POOL zgrp.\nDATA gv_count TYPE i.",
            "zgrp.fugr.saplzgrp.abap": "INCLUDE lzgrptop.",
          },
        },
      ]),
      obj("FUNC:Z_FM", [
        { v: 1, attrs: { group: "ZGRP" }, files: { "zgrp.fugr.z_fm.abap": "FUNCTION z_fm.\nENDFUNCTION." } },
      ]),
      obj("FUNC:Z_SEEDED", [{ v: 1, attrs: { group: "ZSEEDED" }, source: "rv = 1." }]),
    ]);
    const idx = new LandscapeIndex(L);
    const names = stateFiles(idx, idx.active("K4Q")).map((f) => f.name);
    expect(names.filter((n) => n.startsWith("zgrp."))).toEqual([
      "zgrp.fugr.lzgrptop.abap",
      "zgrp.fugr.saplzgrp.abap",
      "zgrp.fugr.xml",
      "zgrp.fugr.z_fm.abap",
    ]);
    // A seeded module without a group object still gets a synthesized frame.
    expect(names.filter((n) => n.startsWith("zseeded."))).toEqual([
      "zseeded.fugr.lzseededtop.abap",
      "zseeded.fugr.saplzseeded.abap",
      "zseeded.fugr.xml",
      "zseeded.fugr.z_seeded.abap",
    ]);
  });
});
