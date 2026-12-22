import { describe, expect, it } from "vitest";
import { scanCodeRules } from "../src/abap/rules";
import { abaplintMissingName } from "../src/checks/dependency";
import { parseLevel } from "../src/checks/governance";
import { runGate } from "../src/gate";
import type {
  ChangeSet,
  CustomizingEntry,
  DdicDef,
  DdicField,
  Finding,
  FuncParam,
  GateCheckId,
  GateConfig,
  Landscape,
  ObjectAttrs,
  ObjectVersion,
  RepoObject,
  ReviewRequest,
  SystemState,
} from "../src/model/types";
import { del, landscape, mod, obj, staticClass, tr } from "./support/build";

/**
 * Focused cases for each gate check, one behavior per test. Findings are compared in full
 * (severity, check, object, line, ref, message, fingerprint, rule), so a change in wording or
 * identity is a visible diff. These cases, with the golden set, are what StrykerJS mutates the
 * checks against (stryker.config.json).
 */

const brief = (f: Finding) =>
  [
    f.severity,
    f.check,
    f.object ?? "-",
    f.line ?? "-",
    f.ref ?? "-",
    f.message,
    f.fingerprint,
    ...(f.rule ? [`rule=${f.rule}`] : []),
  ].join(" | ");

function gate(
  L: Landscape,
  change: string,
  only?: GateCheckId[],
  extra: Partial<ReviewRequest> = {},
): string[] {
  return runGate(L, { change, target: "K4Q", ...extra }, only ? { only } : {}).findings.map(brief);
}

const CHANGE = "K4DK900500";

/** An object at version 1 in every system and, when given, version 2 carried by `transport`. */
function changed(
  key: string,
  v1: Omit<ObjectVersion, "v"> | undefined,
  v2: Omit<ObjectVersion, "v">,
  transport = CHANGE,
  pkg?: string,
): RepoObject {
  const versions: ObjectVersion[] = [];
  if (v1) versions.push({ v: 1, ...v1 });
  versions.push({ v: 2, transport, ...v2 });
  return obj(key, versions, pkg);
}

/** A report: line 1 REPORT, line 2 blank, line 3 START-OF-SELECTION, `body` from line 4. */
const report = (name: string, body: string[]) =>
  `${[`REPORT ${name.toLowerCase()}.`, "", "START-OF-SELECTION.", ...body.map((b) => `  ${b}`)].join("\n")}\n`;

const src = (name: string, body: string[]): Omit<ObjectVersion, "v"> => ({ source: report(name, body) });

/** A class with instance methods that each return a constant. */
function cls(name: string, methods: string[]): string {
  const lower = name.toLowerCase();
  return [
    `CLASS ${lower} DEFINITION PUBLIC CREATE PUBLIC.`,
    "  PUBLIC SECTION.",
    ...methods.map((m) => `    METHODS ${m} RETURNING VALUE(rv) TYPE i.`),
    "ENDCLASS.",
    "",
    `CLASS ${lower} IMPLEMENTATION.`,
    ...methods.flatMap((m) => [`  METHOD ${m}.`, "    rv = 1.", "  ENDMETHOD."]),
    "ENDCLASS.",
    "",
  ].join("\n");
}

const state = (
  objects: Record<string, number> = {},
  customizing: SystemState["customizing"] = [],
): SystemState => ({
  all: 1,
  objects,
  customizing,
});

/** Every system at version 1 of everything, and K4Q with `k4q` on top. */
const withTarget = (k4q: SystemState) => ({ state: { K4D: state(), K4Q: k4q, K4P: state() } });

type Table = Extract<DdicDef, { kind: "table" }>;
const table = (
  fields: DdicField[],
  extra: Partial<Omit<Table, "kind" | "fields">> = {},
): Omit<ObjectVersion, "v"> => ({
  ddic: { kind: "table", fields, ...extra },
});
const dtel = (d: Omit<Extract<DdicDef, { kind: "dataElement" }>, "kind">): Omit<ObjectVersion, "v"> => ({
  ddic: { kind: "dataElement", ...d },
});
const doma = (type: string, length: number, decimals?: number): Omit<ObjectVersion, "v"> => ({
  ddic: { kind: "domain", type, length, ...(decimals === undefined ? {} : { decimals }) },
});
const MANDT: DdicField = { name: "MANDT", type: "CLNT", length: 3, key: true };
const KUNNR: DdicField = { name: "KUNNR", type: "CHAR", length: 10, key: true };

describe("missing_dependency: names in abaplint messages", () => {
  it.each([
    ['Method "apply_campaign" not found, methodCallChain', "APPLY_CAMPAIGN", true],
    ['Method importing parameter "iv_extra" does not exist', "IV_EXTRA", true],
    ['Method exporting parameter "ev_total" does not exist', "EV_TOTAL", true],
    ['Method changing parameter "cv_state" does not exist', "CV_STATE", true],
    ['Attribute or constant "gc_rate" not found in "zcl_sd_pricing"', "GC_RATE", true],
    ['Component "amount_net" not found', "AMOUNT_NET", true],
    ["checkFields, field ZZ_BONUS not found", "ZZ_BONUS", true],
    ["Class ZCL_SD_CAMPAIGN not found", "ZCL_SD_CAMPAIGN", false],
    ["Interface ZIF_SD_RULES not found", "ZIF_SD_RULES", false],
    ['Database table or view "ZSD_GONE" not found', "ZSD_GONE", false],
    ["Database table or view ZSD_PLAIN not found", "ZSD_PLAIN", false],
    ['Variable "LS_ROW" contains unknown: ZSD_ROW not found', "ZSD_ROW", false],
    ['Variable "LS_ROW" contains unknown: ZSD_ROW-AMOUNT not found', "ZSD_ROW", false],
    ['Variable "LS_ROW" contains unknown: ZIF_SD_TYPES~TY_ROW not found', "ZIF_SD_TYPES", false],
    ["ZSD_DTEL not found, lookup", "ZSD_DTEL", false],
    ["/KST/CL_PRICING not found, lookup", "/KST/CL_PRICING", false],
    ['Type "ZSD_ROWS" not found', "ZSD_ROWS", false],
    ["Type ZSD_PLAIN_ROWS not found", "ZSD_PLAIN_ROWS", false],
    ["Include ZR_SD_TOP not found", "ZR_SD_TOP", false],
    ['Superclass "ZCL_SD_BASE" not found', "ZCL_SD_BASE", false],
    ["Superclass ZCL_SD_ROOT not found", "ZCL_SD_ROOT", false],
  ] as const)("%s", (message, name, member) => {
    expect(abaplintMissingName(message)).toEqual({ name, member });
  });

  it.each([
    'Static Method "run" not found',
    'Its Method importing parameter "iv_x" does not exist',
    'Static Attribute or constant "gc_x" not found',
    'Inner Component "amount" not found',
    "Local Class ZCL_X not found",
    "Local Interface ZIF_X not found",
    "The Database table or view ZT_X not found",
    'Variable "X": ZSD_DTEL not found, lookup',
    "Unknown Type ZSD_X not found",
    "Program Include ZR_X not found",
    "Its Superclass ZCL_X not found",
    "Method not found",
    "Variable LV_X is not used",
  ])("ignores: %s", (message) => {
    expect(abaplintMissingName(message)).toBeUndefined();
  });
});

describe("missing_dependency", () => {
  const only: GateCheckId[] = ["missing_dependency"];

  it("names the not-yet-imported transport that ships a missing program, the earliest export first", () => {
    const L = landscape(
      [
        changed(
          "PROG:ZR_DEP",
          src("ZR_DEP", ["WRITE / 'x'."]),
          src("ZR_DEP", ["SUBMIT zr_dep_target AND RETURN."]),
        ),
        obj("PROG:ZR_DEP_TARGET", [
          { v: 1, transport: "K4DK900511", ...src("ZR_DEP_TARGET", ["WRITE / 'y'."]) },
        ]),
        obj("PROG:ZR_DEP_OTHER", [
          { v: 1, transport: "K4DK900511", ...src("ZR_DEP_OTHER", ["WRITE / 'z'."]) },
        ]),
      ],
      [
        tr(CHANGE, [mod("PROG:ZR_DEP", 2)]),
        tr("K4DK900510", [mod("PROG:ZR_DEP_TARGET", 1)], { exportedAt: "2026-12-02T10:00:00Z" }),
        tr("K4DK900511", [mod("PROG:ZR_DEP_OTHER", 1), mod("PROG:ZR_DEP_TARGET", 1)], {
          exportedAt: "2026-12-01T10:00:00Z",
        }),
      ],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | missing_dependency | PROG:ZR_DEP | 4 | K4DK900511 | Program ZR_DEP_TARGET does not exist in K4Q after the import; it ships with K4DK900511, which is not imported yet | missing_dependency|PROG:ZR_DEP|object|ZR_DEP_TARGET",
      ]
    `);
  });

  it("reports a binding whose service definition is missing, without a line", () => {
    const L = landscape(
      [
        changed("SRVB:ZUI_DEP", { attrs: { service: "ZSD_OK" } }, { attrs: { service: "ZSD_GONE" } }),
        obj("SRVD:ZSD_OK", [{ v: 1, source: "define service ZSD_OK { }" }]),
      ],
      [tr(CHANGE, [mod("SRVB:ZUI_DEP", 2)])],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | missing_dependency | SRVB:ZUI_DEP | - | - | Service definition ZSD_GONE does not exist in K4Q after the import | missing_dependency|SRVB:ZUI_DEP|object|ZSD_GONE",
      ]
    `);
  });

  const COND: DdicField[] = [MANDT, KUNNR, { name: "AMOUNT", type: "DEC", length: 15, decimals: 2 }];

  it("reports missing fields and function module parameters, and skips remote calls", () => {
    const L = landscape(
      [
        changed(
          "PROG:ZR_DEP",
          src("ZR_DEP", ["WRITE / 'x'."]),
          src("ZR_DEP", [
            "DATA lv_bonus TYPE zsd_cond-zz_bonus.",
            "CALL FUNCTION 'Z_SD_PRICE' EXPORTING iv_bogus = 1.",
            "CALL FUNCTION 'Z_SD_REMOTE_GONE' DESTINATION 'NONE'.",
          ]),
        ),
        obj("TABL:ZSD_COND", [
          { v: 1, ...table(COND) },
          {
            v: 2,
            transport: "K4DK900520",
            ...table([...COND, { name: "ZZ_BONUS", type: "DEC", length: 15, decimals: 2 }]),
          },
        ]),
        obj("DTEL:ZSD_COND", [{ v: 1, transport: "K4DK900519", ...dtel({ type: "CHAR", length: 3 }) }]),
        obj("FUNC:Z_SD_PRICE", [
          {
            v: 1,
            attrs: { group: "ZSD_API", params: [{ kind: "importing", name: "IV_QTY", type: "INT4" }] },
            source: "FUNCTION z_sd_price.\nENDFUNCTION.\n",
          },
        ]),
      ],
      [
        tr(CHANGE, [mod("PROG:ZR_DEP", 2)]),
        tr("K4DK900519", [mod("DTEL:ZSD_COND", 1)], { exportedAt: "2026-12-01T09:00:00Z" }),
        tr("K4DK900520", [mod("TABL:ZSD_COND", 2)], { exportedAt: "2026-12-01T10:00:00Z" }),
      ],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | missing_dependency | PROG:ZR_DEP | 4 | K4DK900520 | Type ZSD_COND has no field ZZ_BONUS in K4Q after the import; it ships with K4DK900520, which is not imported yet | missing_dependency|PROG:ZR_DEP|member|ZSD_COND|ZZ_BONUS",
        "BLOCK | missing_dependency | PROG:ZR_DEP | 5 | - | Function module Z_SD_PRICE has no importing parameter IV_BOGUS in K4Q after the import | missing_dependency|PROG:ZR_DEP|member|Z_SD_PRICE|IV_BOGUS",
      ]
    `);
  });

  it("reports each missing object once where it is named, and marks what the target already lacks", () => {
    const L = landscape(
      [
        changed(
          "PROG:ZR_DEP",
          src("ZR_DEP", ["DATA(lo_a) = NEW zcl_gone_old( )."]),
          src("ZR_DEP", [
            "DATA(lo_a) = NEW zcl_gone_old( ).",
            "zcl_gone=>run( ).",
            "zcl_gone=>stop( ).",
            "zcl_plain=>go( ).",
            "DATA(lo_b) = NEW zcl_plain( ).",
            "DATA(lo_c) = NEW zcl_gone_old( ).",
            "DATA(lo_d) = NEW zcl_twice( ). DATA(lo_e) = NEW zcl_twice( ).",
          ]),
        ),
      ],
      [tr(CHANGE, [mod("PROG:ZR_DEP", 2)])],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | missing_dependency | PROG:ZR_DEP | 5 | - | Class or interface ZCL_GONE does not exist in K4Q after the import | missing_dependency|PROG:ZR_DEP|object|ZCL_GONE",
        "BLOCK | missing_dependency | PROG:ZR_DEP | 8 | - | Class ZCL_PLAIN does not exist in K4Q after the import | missing_dependency|PROG:ZR_DEP|object|ZCL_PLAIN",
        "BLOCK | missing_dependency | PROG:ZR_DEP | 10 | - | Class ZCL_TWICE does not exist in K4Q after the import | missing_dependency|PROG:ZR_DEP|object|ZCL_TWICE",
        "INFO | missing_dependency | PROG:ZR_DEP | 4 | - | Class ZCL_GONE_OLD does not exist in K4Q after the import (already in the target before this change) | missing_dependency|PROG:ZR_DEP|object|ZCL_GONE_OLD",
        "INFO | missing_dependency | PROG:ZR_DEP | 9 | - | Class ZCL_GONE_OLD does not exist in K4Q after the import (already in the target before this change) | missing_dependency|PROG:ZR_DEP|object|ZCL_GONE_OLD",
      ]
    `);
  });

  it("reports a method the change removes while code in the change still calls it", () => {
    const L = landscape(
      [
        obj("CLAS:ZCL_HELPER", [
          { v: 1, source: staticClass("ZCL_HELPER", ["run", "stop"]) },
          { v: 2, transport: CHANGE, source: staticClass("ZCL_HELPER", ["run"]) },
        ]),
        changed(
          "PROG:ZR_DEP",
          src("ZR_DEP", ["DATA(lv_a) = zcl_helper=>stop( )."]),
          src("ZR_DEP", ["DATA(lv_a) = zcl_helper=>stop( ).", "DATA(lv_b) = zcl_helper=>run( )."]),
        ),
      ],
      [tr(CHANGE, [mod("CLAS:ZCL_HELPER", 2), mod("PROG:ZR_DEP", 2)])],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | missing_dependency | PROG:ZR_DEP | 4 | - | Class or interface ZCL_HELPER has no method STOP in K4Q after the import | missing_dependency|PROG:ZR_DEP|member|ZCL_HELPER|STOP",
      ]
    `);
  });

  it("names the earliest transport whose version actually defines the missing member", () => {
    const L = landscape(
      [
        changed(
          "PROG:ZR_DEP",
          src("ZR_DEP", ["DATA(lv_a) = zcl_helper=>run( )."]),
          src("ZR_DEP", ["DATA(lv_a) = zcl_helper=>run( ).", "DATA(lv_b) = zcl_helper=>halt( )."]),
        ),
        obj("CLAS:ZCL_HELPER", [
          { v: 1, source: staticClass("ZCL_HELPER", ["run"]) },
          { v: 2, transport: "K4DK900540", source: staticClass("ZCL_HELPER", ["run", "stop"]) },
          { v: 3, transport: "K4DK900541", source: staticClass("ZCL_HELPER", ["run", "stop", "halt"]) },
        ]),
      ],
      [
        tr(CHANGE, [mod("PROG:ZR_DEP", 2)]),
        tr("K4DK900541", [mod("CLAS:ZCL_HELPER", 3)], { exportedAt: "2026-12-02T10:00:00Z" }),
        tr("K4DK900540", [mod("CLAS:ZCL_HELPER", 2)], { exportedAt: "2026-12-01T10:00:00Z" }),
      ],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | missing_dependency | PROG:ZR_DEP | 5 | K4DK900541 | Class or interface ZCL_HELPER has no method HALT in K4Q after the import; it ships with K4DK900541, which is not imported yet | missing_dependency|PROG:ZR_DEP|member|ZCL_HELPER|HALT",
      ]
    `);
  });

  it("resolves SAP objects the landscape models and leaves the others to the target", () => {
    const L = landscape(
      [
        changed(
          "PROG:ZR_DEP",
          src("ZR_DEP", ["WRITE / 'x'."]),
          src("ZR_DEP", ["DATA(lv_a) = cl_sap_helper=>gone( ).", "DATA(lv_b) = cl_sap_unknown=>run( )."]),
        ),
        obj("CLAS:CL_SAP_HELPER", [{ v: 1, source: staticClass("CL_SAP_HELPER", ["run"]) }], "SABP"),
      ],
      [tr(CHANGE, [mod("PROG:ZR_DEP", 2)])],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | missing_dependency | PROG:ZR_DEP | 4 | - | Class or interface CL_SAP_HELPER has no method GONE in K4Q after the import | missing_dependency|PROG:ZR_DEP|member|CL_SAP_HELPER|GONE",
      ]
    `);
  });

  const FACTORY = [
    "CLASS zcl_factory DEFINITION PUBLIC CREATE PUBLIC.",
    "  PUBLIC SECTION.",
    "    CLASS-METHODS create RETURNING VALUE(ro) TYPE REF TO zcl_product.",
    "ENDCLASS.",
    "",
    "CLASS zcl_factory IMPLEMENTATION.",
    "  METHOD create.",
    "    ro = NEW #( ).",
    "  ENDMETHOD.",
    "ENDCLASS.",
    "",
  ].join("\n");

  /**
   * ZCL_PRODUCT gains STOP in K4DK900530. K4DK900529 is exported earlier without it, K4DK900531
   * later with it, and K4DK900528 (earliest) ships an unrelated class that also has a STOP.
   */
  function factoryLandscape(v1: string[], v2: string[]): Landscape {
    return landscape(
      [
        changed("PROG:ZR_DEP", src("ZR_DEP", v1), src("ZR_DEP", v2)),
        obj("CLAS:ZCL_PRODUCT", [
          { v: 1, source: cls("ZCL_PRODUCT", ["run"]) },
          { v: 2, transport: "K4DK900529", source: cls("ZCL_PRODUCT", ["run", "halt"]) },
          { v: 3, transport: "K4DK900530", source: cls("ZCL_PRODUCT", ["run", "stop"]) },
          { v: 4, transport: "K4DK900531", source: cls("ZCL_PRODUCT", ["run", "stop", "halt"]) },
        ]),
        obj("CLAS:ZCL_FACTORY", [{ v: 1, source: FACTORY }]),
        obj("CLAS:ZCL_OTHER", [{ v: 1, transport: "K4DK900528", source: cls("ZCL_OTHER", ["stop"]) }]),
      ],
      [
        tr(CHANGE, [mod("PROG:ZR_DEP", 2)]),
        tr("K4DK900531", [mod("CLAS:ZCL_PRODUCT", 4)], { exportedAt: "2026-12-04T10:00:00Z" }),
        tr("K4DK900528", [mod("CLAS:ZCL_OTHER", 1)], { exportedAt: "2026-12-01T10:00:00Z" }),
        tr("K4DK900529", [mod("CLAS:ZCL_PRODUCT", 2)], { exportedAt: "2026-12-02T10:00:00Z" }),
        tr("K4DK900530", [mod("CLAS:ZCL_PRODUCT", 3)], { exportedAt: "2026-12-03T10:00:00Z" }),
      ],
    );
  }

  it("falls back to the type-aware syntax check for calls on a factory's result", () => {
    const L = factoryLandscape(
      ["DATA lo_p TYPE REF TO zcl_product.", "lo_p = zcl_factory=>create( ).", "WRITE / lo_p->run( )."],
      [
        "DATA lo_p TYPE REF TO zcl_product.",
        "lo_p = zcl_factory=>create( ).",
        "WRITE / zcl_factory=>create( )->stop( ).",
        "lcl_gone=>run( ).",
      ],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | missing_dependency | PROG:ZR_DEP | 6 | K4DK900530 | STOP is not defined in K4Q after the import (Method "stop" not found, methodCallChain); it ships with K4DK900530, which is not imported yet | missing_dependency|PROG:ZR_DEP|abaplint|STOP",
      ]
    `);
  });

  it("reports a second use of a missing member that only the syntax check sees", () => {
    const L = factoryLandscape(
      ["DATA lo_p TYPE REF TO zcl_product.", "lo_p = zcl_factory=>create( ).", "WRITE / lo_p->run( )."],
      [
        "DATA lo_p TYPE REF TO zcl_product.",
        "lo_p = zcl_factory=>create( ).",
        "WRITE / lo_p->stop( ).",
        "WRITE / zcl_factory=>create( )->stop( ).",
      ],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | missing_dependency | PROG:ZR_DEP | 6 | K4DK900530 | Class or interface ZCL_PRODUCT has no method STOP in K4Q after the import; it ships with K4DK900530, which is not imported yet | missing_dependency|PROG:ZR_DEP|member|ZCL_PRODUCT|STOP",
        "BLOCK | missing_dependency | PROG:ZR_DEP | 7 | K4DK900530 | STOP is not defined in K4Q after the import (Method "stop" not found, methodCallChain); it ships with K4DK900530, which is not imported yet | missing_dependency|PROG:ZR_DEP|abaplint|STOP",
      ]
    `);
  });

  it("leaves syntax errors the target already had to the pre-existing check", () => {
    const L = factoryLandscape(
      ["DATA lo_p TYPE REF TO zcl_product.", "WRITE / zcl_factory=>create( )->stop( )."],
      ["DATA lo_p TYPE REF TO zcl_product.", "WRITE / zcl_factory=>create( )->stop( ).", "WRITE / 'more'."],
    );
    expect(gate(L, CHANGE, only)).toEqual([]);
  });
});

describe("ddic_consistency", () => {
  const only: GateCheckId[] = ["ddic_consistency"];
  const carry = (keys: string[], extra: ChangeSet["items"] = []) => [
    tr(CHANGE, [...keys.map((k) => mod(k, 2)), ...extra]),
  ];

  it.each([
    [10, "DATS", true],
    [0, "DATS", false],
    [10, "CHAR", false],
  ] as const)("checks unchanged tables with %i rows when the domain becomes %s", (rows, type, blocked) => {
    const L = landscape(
      [
        changed("DOMA:Z_ID_DOMAIN", doma("CHAR", 8), doma(type, 8)),
        obj("DTEL:Z_ID_ELEMENT", [{ v: 1, ...dtel({ domain: "Z_ID_DOMAIN" }) }]),
        obj("TABL:Z_ORDERS", [
          { v: 1, ...table([{ name: "ORDER_ID", rollname: "Z_ID_ELEMENT" }], { rows }) },
        ]),
      ],
      carry(["DOMA:Z_ID_DOMAIN"]),
    );
    expect(
      gate(L, CHANGE, only).some((row) => row.includes("BLOCK | ddic_consistency | TABL:Z_ORDERS")),
    ).toBe(blocked);
  });
  it("compares domain lengths and decimals", () => {
    const keys = [
      "DOMA:ZD_LEN",
      "DOMA:ZD_UP",
      "DOMA:ZD_SAME",
      "DOMA:ZD_DEC",
      "DOMA:ZD_DEC_UP",
      "DOMA:ZD_NEW",
    ];
    const L = landscape(
      [
        changed("DOMA:ZD_LEN", doma("CHAR", 10), doma("CHAR", 5)),
        changed("DOMA:ZD_UP", doma("CHAR", 10), doma("CHAR", 20)),
        changed("DOMA:ZD_SAME", doma("CHAR", 10), doma("CHAR", 10)),
        changed("DOMA:ZD_DEC", doma("DEC", 15, 2), doma("DEC", 15)),
        changed("DOMA:ZD_DEC_UP", doma("DEC", 15), doma("DEC", 15, 2)),
        changed("DOMA:ZD_NEW", undefined, doma("CHAR", 4)),
      ],
      carry(keys),
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | ddic_consistency | DOMA:ZD_DEC | - | - | Domain ZD_DEC decimals reduced from 2 to 0 | ddic_consistency|DOMA:ZD_DEC|decimals",
        "BLOCK | ddic_consistency | DOMA:ZD_LEN | - | - | Domain ZD_LEN length reduced from 10 to 5 | ddic_consistency|DOMA:ZD_LEN|length",
        "INFO | ddic_consistency | DOMA:ZD_UP | - | - | Domain ZD_UP length increased to 20 | ddic_consistency|DOMA:ZD_UP|length+",
      ]
    `);
  });

  it("compares data element lengths and decimals, through the domain when there is one", () => {
    const keys = [
      "DTEL:ZE_LEN",
      "DTEL:ZE_UP",
      "DTEL:ZE_SAME",
      "DTEL:ZE_DEC",
      "DTEL:ZE_DOM",
      "DTEL:ZE_NODOM",
      "DTEL:ZE_BARE",
      "DTEL:ZE_NOLEN",
      "DTEL:ZE_NEW",
    ];
    const L = landscape(
      [
        changed("DTEL:ZE_LEN", dtel({ type: "CHAR", length: 10 }), dtel({ type: "CHAR", length: 4 })),
        changed("DTEL:ZE_UP", dtel({ type: "CHAR", length: 10 }), dtel({ type: "CHAR", length: 12 })),
        changed(
          "DTEL:ZE_SAME",
          dtel({ type: "CHAR", length: 10 }),
          dtel({ type: "CHAR", length: 10, label: "New" }),
        ),
        changed(
          "DTEL:ZE_DEC",
          dtel({ type: "DEC", length: 15, decimals: 3 }),
          dtel({ type: "DEC", length: 15 }),
        ),
        changed("DTEL:ZE_DOM", dtel({ domain: "ZD_TEN" }), dtel({ domain: "ZD_SIX" })),
        changed(
          "DTEL:ZE_NODOM",
          dtel({ domain: "ZD_MISSING", type: "CHAR", length: 10 }),
          dtel({ domain: "ZD_MISSING", type: "CHAR", length: 8 }),
        ),
        changed(
          "DTEL:ZE_BARE",
          dtel({ domain: "ZD_MISSING" }),
          dtel({ domain: "ZD_MISSING", label: "Bare" }),
        ),
        changed("DTEL:ZE_NOLEN", dtel({ type: "STRG" }), dtel({ type: "CHAR", length: 10 })),
        changed("DTEL:ZE_NEW", undefined, dtel({ type: "CHAR", length: 1 })),
        obj("DOMA:ZD_TEN", [{ v: 1, ...doma("CHAR", 10) }]),
        obj("DOMA:ZD_SIX", [{ v: 1, ...doma("CHAR", 6) }]),
      ],
      carry(keys),
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | ddic_consistency | DTEL:ZE_DEC | - | - | Data element ZE_DEC decimals reduced from 3 to 0 | ddic_consistency|DTEL:ZE_DEC|decimals",
        "BLOCK | ddic_consistency | DTEL:ZE_DOM | - | - | Data element ZE_DOM length reduced from 10 to 6 | ddic_consistency|DTEL:ZE_DOM|length",
        "BLOCK | ddic_consistency | DTEL:ZE_LEN | - | - | Data element ZE_LEN length reduced from 10 to 4 | ddic_consistency|DTEL:ZE_LEN|length",
        "BLOCK | ddic_consistency | DTEL:ZE_NODOM | - | - | Data element ZE_NODOM length reduced from 10 to 8 | ddic_consistency|DTEL:ZE_NODOM|length",
        "INFO | ddic_consistency | DTEL:ZE_UP | - | - | Data element ZE_UP length increased to 12 | ddic_consistency|DTEL:ZE_UP|length+",
      ]
    `);
  });

  it("blocks removing a field that code still uses, at every use", () => {
    const old: DdicField[] = [...COND_FIELDS(), { name: "ZZ_OLD", type: "CHAR", length: 1 }];
    const L = landscape(
      [
        changed("TABL:ZSD_COND", table(old), table(COND_FIELDS())),
        obj("PROG:ZR_U1", [
          {
            v: 1,
            ...src("ZR_U1", [
              "DATA ls_row TYPE zsd_cond.",
              "ls_row-zz_old = ls_row-zz_old && 'X'.",
              "WRITE / ls_row-zz_old.",
            ]),
          },
        ]),
        obj("PROG:ZR_U2", [
          {
            v: 1,
            ...src("ZR_U2", [
              "SELECT SINGLE zz_old FROM zsd_cond INTO @DATA(lv_old) WHERE kunnr = '1'.",
              "WRITE / lv_old.",
            ]),
          },
        ]),
        obj("PROG:ZR_U3", [
          { v: 1, ...src("ZR_U3", ["DATA lv_old TYPE zsd_cond-zz_old.", "WRITE / lv_old."]) },
        ]),
        obj("PROG:ZR_U4", [
          { v: 1, ...src("ZR_U4", ["DATA ls_row TYPE zsd_cond.", "WRITE / ls_row-amount."]) },
        ]),
      ],
      carry(["TABL:ZSD_COND"]),
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | ddic_consistency | PROG:ZR_U1 | 5 | TABL:ZSD_COND | Uses field ZSD_COND-ZZ_OLD, which this change removes | ddic_consistency|PROG:ZR_U1|uses|ZSD_COND-ZZ_OLD",
        "BLOCK | ddic_consistency | PROG:ZR_U1 | 6 | TABL:ZSD_COND | Uses field ZSD_COND-ZZ_OLD, which this change removes | ddic_consistency|PROG:ZR_U1|uses|ZSD_COND-ZZ_OLD",
        "BLOCK | ddic_consistency | PROG:ZR_U2 | 4 | TABL:ZSD_COND | Uses field ZSD_COND-ZZ_OLD, which this change removes | ddic_consistency|PROG:ZR_U2|uses|ZSD_COND-ZZ_OLD",
        "BLOCK | ddic_consistency | PROG:ZR_U3 | 4 | TABL:ZSD_COND | Uses field ZSD_COND-ZZ_OLD, which this change removes | ddic_consistency|PROG:ZR_U3|uses|ZSD_COND-ZZ_OLD",
        "BLOCK | ddic_consistency | TABL:ZSD_COND | - | PROG:ZR_U1 | Field ZSD_COND-ZZ_OLD is removed or renamed, but 4 place(s) still use it (first: PROG:ZR_U1 line 5) | ddic_consistency|TABL:ZSD_COND|removed|ZZ_OLD",
      ]
    `);
  });

  it("warns when an unused field is dropped from a table with data, and notes it otherwise", () => {
    const NOTE: DdicField = { name: "NOTE", type: "CHAR", length: 40 };
    const L = landscape(
      [
        changed(
          "TABL:ZSD_DATA",
          table([MANDT, KUNNR, NOTE], { rows: 500 }),
          table([MANDT, KUNNR], { rows: 500 }),
        ),
        changed("TABL:ZSD_EMPTY", table([MANDT, KUNNR, NOTE], { rows: 0 }), table([MANDT, KUNNR])),
        changed(
          "TABL:ZSD_STRU",
          table([KUNNR, NOTE], { rows: 500, tabclass: "INTTAB" }),
          table([KUNNR], { tabclass: "INTTAB" }),
        ),
      ],
      carry(["TABL:ZSD_DATA", "TABL:ZSD_EMPTY", "TABL:ZSD_STRU"]),
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "WARN | ddic_consistency | TABL:ZSD_DATA | - | - | Field ZSD_DATA-NOTE is removed from a table with about 500 rows: its data is lost | ddic_consistency|TABL:ZSD_DATA|dropped|NOTE",
        "INFO | ddic_consistency | TABL:ZSD_EMPTY | - | - | Field ZSD_EMPTY-NOTE is removed; no code uses it and the table has no data | ddic_consistency|TABL:ZSD_EMPTY|dropped|NOTE",
        "INFO | ddic_consistency | TABL:ZSD_STRU | - | - | Field ZSD_STRU-NOTE is removed; no code uses it and the table has no data | ddic_consistency|TABL:ZSD_STRU|dropped|NOTE",
      ]
    `);
  });

  it("compares field types, lengths and decimals on a table with data", () => {
    const SAFE: Array<[string, string]> = [
      ["NUMC", "CHAR"],
      ["INT1", "INT2"],
      ["INT1", "INT4"],
      ["INT1", "INT8"],
      ["INT2", "INT4"],
      ["INT2", "INT8"],
      ["INT4", "INT8"],
      ["CHAR", "SSTR"],
      ["CHAR", "STRG"],
      ["SSTR", "STRG"],
      ["DATS", "CHAR"],
      ["TIMS", "CHAR"],
    ];
    const before: DdicField[] = [
      MANDT,
      KUNNR,
      { name: "F_LEN", type: "CHAR", length: 10 },
      { name: "F_UP", type: "CHAR", length: 10 },
      { name: "F_SAME", type: "CHAR", length: 10 },
      { name: "F_DEC", type: "DEC", length: 15, decimals: 2 },
      { name: "F_NUMC", type: "CHAR", length: 10 },
      { name: "F_INT", type: "DEC", length: 15 },
      { name: "F_NOTYPE" },
      { name: "F_ROLL_GONE", rollname: "ZE_MISSING", type: "char", length: 10 },
      { name: "F_UNTYPED", rollname: "ZE_MISSING" },
      { name: "F_VIA_DOMA", rollname: "ZE_DOMA" },
      { name: "F_VIA_DTEL", rollname: "ZE_PLAIN" },
      { name: "F_DOMA_GONE", rollname: "ZE_NODOM" },
      ...SAFE.map(([a], i) => ({ name: `W${i + 1}`, type: a })),
    ];
    const after: DdicField[] = [
      MANDT,
      KUNNR,
      { name: "F_LEN", type: "CHAR", length: 5 },
      { name: "F_UP", type: "CHAR", length: 20 },
      { name: "F_SAME", type: "char", length: 10 },
      { name: "F_DEC", type: "DEC", length: 15 },
      { name: "F_NUMC", type: "NUMC", length: 10 },
      { name: "F_INT", type: "INT4" },
      { name: "F_NOTYPE" },
      { name: "F_ROLL_GONE", type: "CHAR", length: 5 },
      { name: "F_UNTYPED", type: "CHAR" },
      { name: "F_VIA_DOMA", type: "CHAR", length: 10 },
      { name: "F_VIA_DTEL", type: "CHAR", length: 10 },
      { name: "F_DOMA_GONE", type: "CHAR", length: 12 },
      ...SAFE.map(([, b], i) => ({ name: `W${i + 1}`, type: b })),
    ];
    const L = landscape(
      [
        changed("TABL:ZSD_WIDE", table(before, { rows: 1000 }), table(after, { rows: 1000 })),
        obj("DTEL:ZE_DOMA", [{ v: 1, ...dtel({ domain: "ZD_CHAR10" }) }]),
        obj("DOMA:ZD_CHAR10", [{ v: 1, ...doma("CHAR", 10) }]),
        obj("DTEL:ZE_PLAIN", [{ v: 1, ...dtel({ type: "CHAR", length: 10 }) }]),
        obj("DTEL:ZE_NODOM", [{ v: 1, ...dtel({ domain: "ZD_GONE", type: "CHAR", length: 12 }) }]),
      ],
      carry(["TABL:ZSD_WIDE"]),
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | ddic_consistency | TABL:ZSD_WIDE | - | - | Field ZSD_WIDE-F_LEN length reduced from 10 to 5 | ddic_consistency|TABL:ZSD_WIDE|length|F_LEN",
        "BLOCK | ddic_consistency | TABL:ZSD_WIDE | - | - | Field ZSD_WIDE-F_DEC decimals reduced from 2 to 0 | ddic_consistency|TABL:ZSD_WIDE|decimals|F_DEC",
        "BLOCK | ddic_consistency | TABL:ZSD_WIDE | - | - | Field ZSD_WIDE-F_NUMC changes type from CHAR to NUMC on a table with about 1000 rows | ddic_consistency|TABL:ZSD_WIDE|type|F_NUMC",
        "BLOCK | ddic_consistency | TABL:ZSD_WIDE | - | - | Field ZSD_WIDE-F_INT changes type from DEC to INT4 on a table with about 1000 rows | ddic_consistency|TABL:ZSD_WIDE|type|F_INT",
        "BLOCK | ddic_consistency | TABL:ZSD_WIDE | - | - | Field ZSD_WIDE-F_ROLL_GONE length reduced from 10 to 5 | ddic_consistency|TABL:ZSD_WIDE|length|F_ROLL_GONE",
        "INFO | ddic_consistency | TABL:ZSD_WIDE | - | - | Field ZSD_WIDE-F_UP length increased to 20 | ddic_consistency|TABL:ZSD_WIDE|length+|F_UP",
      ]
    `);
  });

  it("leaves fields that keep their data element to the data element's own check", () => {
    const L = landscape(
      [
        changed(
          "TABL:ZSD_ROLL",
          table(
            [
              MANDT,
              { name: "R_SAME", rollname: "ZE_AMT" },
              { name: "R_SWAP", rollname: "ZE_OLD10" },
              { name: "R_DELETED", rollname: "ZE_GOING" },
              { name: "R_BRAND", rollname: "ZE_OLD10" },
            ],
            { rows: 50 },
          ),
          table(
            [
              MANDT,
              { name: "R_SAME", rollname: "ze_amt" },
              { name: "R_SWAP", rollname: "ZE_NEW5" },
              { name: "R_DELETED", rollname: "ZE_NEW8" },
              { name: "R_BRAND", rollname: "ZE_BRAND" },
            ],
            { rows: 50 },
          ),
        ),
        changed("DTEL:ZE_AMT", dtel({ type: "CHAR", length: 10 }), dtel({ type: "CHAR", length: 5 })),
        obj("DTEL:ZE_OLD10", [{ v: 1, ...dtel({ type: "CHAR", length: 10 }) }]),
        obj("DTEL:ZE_NEW5", [{ v: 1, ...dtel({ type: "CHAR", length: 5 }) }]),
        obj("DTEL:ZE_NEW8", [{ v: 1, ...dtel({ type: "CHAR", length: 8 }) }]),
        obj("DTEL:ZE_GOING", [{ v: 1, ...dtel({ type: "CHAR", length: 10 }) }]),
        changed("DTEL:ZE_BRAND", undefined, dtel({ type: "CHAR", length: 4 })),
      ],
      carry(["TABL:ZSD_ROLL", "DTEL:ZE_AMT", "DTEL:ZE_BRAND"], [del("DTEL:ZE_GOING")]),
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | ddic_consistency | DTEL:ZE_AMT | - | - | Data element ZE_AMT length reduced from 10 to 5 | ddic_consistency|DTEL:ZE_AMT|length",
        "BLOCK | ddic_consistency | TABL:ZSD_ROLL | - | - | Field ZSD_ROLL-R_SWAP length reduced from 10 to 5 | ddic_consistency|TABL:ZSD_ROLL|length|R_SWAP",
        "BLOCK | ddic_consistency | TABL:ZSD_ROLL | - | - | Field ZSD_ROLL-R_DELETED length reduced from 10 to 8 | ddic_consistency|TABL:ZSD_ROLL|length|R_DELETED",
        "BLOCK | ddic_consistency | TABL:ZSD_ROLL | - | - | Field ZSD_ROLL-R_BRAND length reduced from 10 to 4 | ddic_consistency|TABL:ZSD_ROLL|length|R_BRAND",
      ]
    `);
  });

  it("skips .INCLUDE and .APPEND entries and blocks a key change on a table with data", () => {
    const L = landscape(
      [
        changed(
          "TABL:ZSD_KEYS",
          table(
            [
              MANDT,
              KUNNR,
              { name: ".INCLUDE", rollname: "ZSD_INC" },
              { name: ".APPEND_OLD", rollname: "ZSD_APP1" },
            ],
            { rows: 10 },
          ),
          table(
            [
              MANDT,
              { name: "VKORG", type: "CHAR", length: 4, key: true },
              { ...KUNNR, key: false },
              { name: ".INCLUDE", rollname: "ZSD_INC" },
              { name: ".APPEND_NEW", rollname: "ZSD_APP2" },
            ],
            { rows: 10 },
          ),
        ),
        changed(
          "TABL:ZSD_KEYS0",
          table([MANDT, KUNNR], { rows: 0 }),
          table([MANDT, { ...KUNNR, key: false }]),
        ),
      ],
      carry(["TABL:ZSD_KEYS", "TABL:ZSD_KEYS0"]),
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | ddic_consistency | TABL:ZSD_KEYS | - | - | Key of ZSD_KEYS changes from (MANDT,KUNNR) to (MANDT,VKORG) on a table with about 10 rows | ddic_consistency|TABL:ZSD_KEYS|key",
        "INFO | ddic_consistency | TABL:ZSD_KEYS | - | - | Field ZSD_KEYS-VKORG added | ddic_consistency|TABL:ZSD_KEYS|added|VKORG",
      ]
    `);
  });

  it("checks transparent tables only, and objects whose kind is unchanged", () => {
    const L = landscape(
      [
        changed(
          "VIEW:ZV_COND",
          table([MANDT, KUNNR, { name: "NOTE", type: "CHAR", length: 4 }], { rows: 9 }),
          table([MANDT, KUNNR]),
        ),
        changed("TABL:ZSD_KIND", table([MANDT], { rows: 9 }), {
          ddic: { kind: "tableType", rowType: "ZSD_A" },
        }),
        changed("DOMA:ZD_KIND", doma("CHAR", 10), dtel({ type: "CHAR", length: 1 })),
      ],
      carry(["VIEW:ZV_COND", "TABL:ZSD_KIND", "DOMA:ZD_KIND"], [del("DOMA:ZD_TEN")]),
    );
    expect(gate(L, CHANGE, only)).toEqual([]);
  });
});

function COND_FIELDS(): DdicField[] {
  return [MANDT, KUNNR, { name: "AMOUNT", type: "DEC", length: 15, decimals: 2 }];
}

describe("parseLevel", () => {
  it.each([
    ["758 SP02", { release: 758, sp: 2 }],
    ["758", { release: 758, sp: 0 }],
    ["1909 SP3", { release: 1909, sp: 3 }],
    [" 758 SP02 ", { release: 758, sp: 2 }],
    ["SAP758", undefined],
    ["758 SP02 HF1", undefined],
    ["758 SP", undefined],
    ["75", undefined],
    ["", undefined],
    [undefined, undefined],
  ] as const)("%s", (level, expected) => {
    expect(parseLevel(level)).toEqual(expected);
  });
});

describe("component_level", () => {
  const only: GateCheckId[] = ["component_level"];
  const L = (sourceComponents: Record<string, string>) =>
    landscape([], [tr(CHANGE, [], { sourceComponents })]);

  it("blocks another release or a component the target lacks, and warns on a higher support package", () => {
    expect(
      gate(
        L({ SAP_BASIS: "757 SP01", S4CORE: "108 SP05", SAP_UI: "758 SP01", SAP_ABA: "garbage" }),
        CHANGE,
        only,
      ),
    ).toMatchInlineSnapshot(`
      [
        "BLOCK | component_level | - | - | - | Exported from SAP_BASIS release 757; K4Q runs release 758 | component_level|SAP_BASIS",
        "BLOCK | component_level | - | - | - | SAP_UI 758 SP01 was recorded at export, but K4Q has no SAP_UI | component_level|SAP_UI",
        "WARN | component_level | - | - | - | Exported from S4CORE 108 SP05; K4Q is on the lower 108 SP02 | component_level|S4CORE",
      ]
    `);
  });

  it("accepts the same or a lower support package", () => {
    expect(gate(L({ SAP_BASIS: "758 SP01", S4CORE: "108 SP02" }), CHANGE, only)).toEqual([]);
  });
});

describe("critical_object", () => {
  const only: GateCheckId[] = ["critical_object"];
  const config: GateConfig = {
    criticalObjects: [
      { pattern: "ZNOMATCH*", severity: "BLOCK" },
      { pattern: "PROG:ZR_CRIT", severity: "WARN" },
      { pattern: "ZR_CRITN*", severity: "BLOCK" },
      { pattern: "ZR_INFO", severity: "INFO" },
    ],
  };
  const items = [
    mod("PROG:RSPARAM", 2),
    del("PROG:RSDEL"),
    mod("IFLW:PRICING_SYNC", 2),
    mod("VALM:SAP_MAP", 2),
    mod("MTAR:sap_app", 2),
    mod("EDMX:API_SALES", 2),
    mod("PROG:$LOCAL_TEST", 2),
    mod("PROG:ZR_CRIT", 2),
    mod("PROG:ZR_CRITNAME", 2),
    mod("PROG:ZR_INFO", 2),
    mod("PROG:ZR_PLAIN", 2),
  ];
  const customizing: CustomizingEntry[] = [
    { table: "t001", key: "1000", values: { BUTXT: "Kestrel" } },
    { table: "ZSD_CUST", key: "A", values: { X: "1" } },
  ];
  const L = (attributes: ChangeSet["attributes"] = {}) =>
    landscape([], [tr(CHANGE, items, { customizing, attributes })], { config });

  it("warns on SAP objects outside production and on critical objects and tables", () => {
    expect(gate(L(), CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | critical_object | PROG:ZR_CRITNAME | - | - | PROG:ZR_CRITNAME is a critical object (ZR_CRITN*) and is modified | critical_object|PROG:ZR_CRITNAME",
        "WARN | critical_object | PROG:RSDEL | - | - | SAP standard object PROG:RSDEL is deleted without a registered modification key | critical_object|PROG:RSDEL",
        "WARN | critical_object | PROG:RSPARAM | - | - | SAP standard object PROG:RSPARAM is modified without a registered modification key | critical_object|PROG:RSPARAM",
        "WARN | critical_object | PROG:ZR_CRIT | - | - | PROG:ZR_CRIT is a critical object (PROG:ZR_CRIT) and is modified | critical_object|PROG:ZR_CRIT",
        "WARN | critical_object | TABL:T001 | - | - | Customizing in critical table T001 (key 1000) | critical_object|TABL:T001|1000",
      ]
    `);
  });

  it("blocks SAP objects without a modification key in production", () => {
    expect(gate(L(), CHANGE, only, { target: "K4P" })).toMatchInlineSnapshot(`
      [
        "BLOCK | critical_object | PROG:RSDEL | - | - | SAP standard object PROG:RSDEL is deleted without a registered modification key | critical_object|PROG:RSDEL",
        "BLOCK | critical_object | PROG:RSPARAM | - | - | SAP standard object PROG:RSPARAM is modified without a registered modification key | critical_object|PROG:RSPARAM",
        "BLOCK | critical_object | PROG:ZR_CRITNAME | - | - | PROG:ZR_CRITNAME is a critical object (ZR_CRITN*) and is modified | critical_object|PROG:ZR_CRITNAME",
        "WARN | critical_object | PROG:ZR_CRIT | - | - | PROG:ZR_CRIT is a critical object (PROG:ZR_CRIT) and is modified | critical_object|PROG:ZR_CRIT",
        "WARN | critical_object | TABL:T001 | - | - | Customizing in critical table T001 (key 1000) | critical_object|TABL:T001|1000",
      ]
    `);
  });

  it("names the modification key when there is one", () => {
    expect(
      gate(L({ modificationKey: "MK-42" }), CHANGE, only, { target: "K4P" }).filter((f) =>
        f.includes("SAP standard"),
      ),
    ).toMatchInlineSnapshot(`
      [
        "WARN | critical_object | PROG:RSDEL | - | - | SAP standard object PROG:RSDEL is deleted with modification key MK-42 | critical_object|PROG:RSDEL",
        "WARN | critical_object | PROG:RSPARAM | - | - | SAP standard object PROG:RSPARAM is modified with modification key MK-42 | critical_object|PROG:RSPARAM",
      ]
    `);
  });
});

describe("ticket_policy", () => {
  const only: GateCheckId[] = ["ticket_policy"];
  const L = (patch: Partial<ChangeSet>) => landscape([], [tr(CHANGE, [], patch)]);

  it.each([
    ["no ticket outside production", { ticket: undefined }, "K4Q"],
    ["no ticket in production", { ticket: undefined }, "K4P"],
    ["a blank ticket", { ticket: "   " }, "K4P"],
    ["a malformed ticket in production", { ticket: "sd-1" }, "K4P"],
    ["a malformed ticket outside production", { ticket: "sd-1" }, "K4Q"],
    ["a padded ticket", { ticket: " SD-1000 " }, "K4P"],
    ["a short description", { description: "  short  " }, "K4Q"],
    ["a description of exactly the minimum", { description: "0123456789" }, "K4Q"],
  ] as const)("%s", (_name, patch, target) => {
    expect(gate(L(patch), CHANGE, only, { target })).toMatchSnapshot();
  });
});

describe("incomplete_tasks", () => {
  it("blocks an open transport and each open task", () => {
    const L = landscape(
      [],
      [
        tr(CHANGE, [], {
          status: "modifiable",
          tasks: [
            { id: "K4DK900501", owner: "LENA", status: "released" },
            { id: "K4DK900502", owner: "PRIYA", status: "modifiable" },
          ],
        }),
      ],
    );
    expect(gate(L, CHANGE, ["incomplete_tasks"])).toMatchInlineSnapshot(`
      [
        "BLOCK | incomplete_tasks | - | - | - | K4DK900500 is not released | incomplete_tasks|transport",
        "BLOCK | incomplete_tasks | - | - | K4DK900502 | Task K4DK900502 (PRIYA) is not released | incomplete_tasks|task|K4DK900502",
      ]
    `);
  });
});

describe("template_protection", () => {
  const only: GateCheckId[] = ["template_protection"];
  const config: GateConfig = {
    protectedPackages: [
      { pattern: "ZTPL*", owners: ["TEMPLATE_TEAM", "ANNA"] },
      { pattern: "U*", owners: ["NOBODY"] },
    ],
    teams: { TEMPLATE_TEAM: ["BOB"] },
  };
  const objects = [
    obj("PROG:ZR_TPL", [{ v: 1, ...src("ZR_TPL", ["WRITE / 1."]) }], "ZTPL_CORE"),
    obj("PROG:ZR_FREE", [{ v: 1, ...src("ZR_FREE", ["WRITE / 1."]) }]),
  ];
  const L = (author: string) =>
    landscape(
      objects,
      [tr(CHANGE, [mod("PROG:ZR_TPL", 1), mod("PROG:ZR_FREE", 1), mod("PROG:ZR_NOWHERE", 1)], { author })],
      { config },
    );

  it("blocks authors outside a protected package's owners", () => {
    expect(gate(L("LENA"), CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | template_protection | PROG:ZR_TPL | - | - | PROG:ZR_TPL is in protected template package ZTPL_CORE; LENA is not one of its owners (TEMPLATE_TEAM, ANNA) | template_protection|PROG:ZR_TPL",
      ]
    `);
  });

  it("lets owners and members of owning teams change it", () => {
    expect(gate(L("bob"), CHANGE, only)).toEqual([]);
    expect(gate(L("Anna"), CHANGE, only)).toEqual([]);
  });
});

describe("sequence", () => {
  it("blocks a newer version imported first and an older one imported after", () => {
    const L = landscape(
      [],
      [
        tr(CHANGE, [mod("PROG:ZR_SEQ", 3), mod("PROG:ZR_SEQ2", 2)]),
        tr("K4DK900601", [mod("PROG:ZR_SEQ", 4)]),
        tr("K4DK900602", [mod("PROG:ZR_SEQ", 3)]),
        tr("K4DK900603", [mod("PROG:ZR_OTHER", 9), mod("PROG:ZR_SEQ", 2)]),
        tr("K4DK900604", [mod("PROG:ZR_SEQ", 5), del("PROG:ZR_SEQ2")]),
      ],
    );
    const pipeline = ["K4DK900601", "K4DK900602", CHANGE, "K4DK900603", "K4DK900604"];
    expect(gate(L, CHANGE, ["sequence"], { pipeline })).toMatchInlineSnapshot(`
      [
        "BLOCK | sequence | PROG:ZR_SEQ | - | K4DK900601 | Wrong sequence: K4DK900601 is imported first with the newer version 4 of PROG:ZR_SEQ, then this change overwrites it with version 3 | sequence|PROG:ZR_SEQ|K4DK900601",
        "BLOCK | sequence | PROG:ZR_SEQ | - | K4DK900603 | Overtaker: this change brings version 3 of PROG:ZR_SEQ ahead of K4DK900603, which is imported later and overwrites it with the older version 2 | sequence|PROG:ZR_SEQ|K4DK900603",
      ]
    `);
  });
});

describe("downgrade", () => {
  it("blocks an older version than the target's, naming the last import that brought the active one", () => {
    const imported = (at: string) => ({ K4Q: { rc: 0, at } });
    const versions = (name: string, n: number, transportOf: (v: number) => string | undefined) =>
      Array.from({ length: n }, (_, i) => {
        const t = transportOf(i + 1);
        return { v: i + 1, ...(t ? { transport: t } : {}), ...src(name, [`WRITE / ${i + 1}.`]) };
      });
    const L = landscape(
      [
        obj(
          "PROG:ZR_DOWN",
          versions("ZR_DOWN", 4, (v) => (v === 1 ? undefined : v === 3 ? "K4DK900799" : `K4DK90079${v}`)),
        ),
        obj(
          "PROG:ZR_DOWN2",
          versions("ZR_DOWN2", 2, (v) => (v === 1 ? undefined : CHANGE)),
        ),
        obj(
          "PROG:ZR_EQ",
          versions("ZR_EQ", 1, () => undefined),
        ),
        obj(
          "PROG:ZR_GONE",
          versions("ZR_GONE", 1, () => undefined),
        ),
      ],
      [
        tr(CHANGE, [
          mod("PROG:ZR_DOWN", 2),
          mod("PROG:ZR_DOWN2", 2),
          mod("PROG:ZR_EQ", 1),
          del("PROG:ZR_GONE"),
        ]),
        tr("K4DK900705", [mod("PROG:ZR_DOWN", 1)], { imported: imported("2026-11-05T00:00:00Z") }),
        tr("K4DK900701", [mod("PROG:ZR_DOWN", 3)], { imported: imported("2026-11-01T00:00:00Z") }),
        tr("K4DK900702", [mod("PROG:ZR_DOWN", 3)], { imported: imported("2026-11-02T00:00:00Z") }),
        tr("K4DK900703", [mod("PROG:ZR_DOWN", 3)], { imported: imported("2026-11-03T00:00:00Z") }),
        tr("K4DK900704", [mod("PROG:ZR_DOWN", 3)], { imported: { K4D: { rc: 0 } } }),
      ],
      withTarget(state({ "PROG:ZR_DOWN": 3, "PROG:ZR_DOWN2": 7 })),
    );
    expect(gate(L, CHANGE, ["downgrade"])).toMatchInlineSnapshot(`
      [
        "BLOCK | downgrade | PROG:ZR_DOWN | - | K4DK900703 | Downgrade: K4Q has version 3 of PROG:ZR_DOWN (from K4DK900703); this change carries the older version 2 | downgrade|PROG:ZR_DOWN",
        "BLOCK | downgrade | PROG:ZR_DOWN2 | - | - | Downgrade: K4Q has version 7 of PROG:ZR_DOWN2; this change carries the older version 2 | downgrade|PROG:ZR_DOWN2",
      ]
    `);
  });
});

describe("parallel_collision", () => {
  it("warns on open or unplanned transports carrying the same object, unless sequence or downgrade covers it", () => {
    const L = landscape(
      [
        changed(
          "PROG:ZR_DEP",
          src("ZR_DEP", ["WRITE / 'x'."]),
          src("ZR_DEP", ["DATA(lv_a) = zcl_ship=>run( )."]),
        ),
        obj("CLAS:ZCL_SHIP", [{ v: 1, transport: "K4DK900811", source: staticClass("ZCL_SHIP", ["run"]) }]),
        obj("PROG:ZR_DWN", [
          { v: 1, ...src("ZR_DWN", ["WRITE / 1."]) },
          { v: 2, transport: CHANGE, ...src("ZR_DWN", ["WRITE / 2."]) },
          { v: 3, transport: "K4DK900806", ...src("ZR_DWN", ["WRITE / 3."]) },
        ]),
      ],
      [
        tr(CHANGE, [mod("PROG:ZR_PAR", 2), mod("PROG:ZR_DEP", 2), mod("PROG:ZR_DWN", 2)]),
        tr("K4DK900801", [mod("PROG:ZR_PAR", 3)], { status: "modifiable" }),
        tr("K4DK900802", [mod("PROG:ZR_PAR", 1)], { status: "modifiable" }),
        tr("K4DK900803", [mod("PROG:ZR_PAR", 4)]),
        tr("K4DK900804", [mod("PROG:ZR_PAR", 1)], { status: "modifiable" }),
        tr("K4DK900805", [mod("PROG:ZR_PAR", 1)]),
        tr("K4DK900806", [mod("PROG:ZR_DWN", 3)], { status: "modifiable" }),
        tr("K4DK900811", [mod("CLAS:ZCL_SHIP", 1), mod("PROG:ZR_DEP", 1)]),
      ],
      withTarget(state({ "PROG:ZR_DWN": 3 })),
    );
    const only: GateCheckId[] = ["missing_dependency", "sequence", "downgrade", "parallel_collision"];
    const pipeline = ["K4DK900802", CHANGE, "K4DK900804", "K4DK900805"];
    expect(gate(L, CHANGE, only, { pipeline })).toMatchInlineSnapshot(`
      [
        "BLOCK | missing_dependency | PROG:ZR_DEP | 4 | K4DK900811 | Class or interface ZCL_SHIP does not exist in K4Q after the import; it ships with K4DK900811, which is not imported yet | missing_dependency|PROG:ZR_DEP|object|ZCL_SHIP",
        "BLOCK | sequence | PROG:ZR_PAR | - | K4DK900804 | Overtaker: this change brings version 2 of PROG:ZR_PAR ahead of K4DK900804, which is imported later and overwrites it with the older version 1 | sequence|PROG:ZR_PAR|K4DK900804",
        "BLOCK | sequence | PROG:ZR_PAR | - | K4DK900805 | Overtaker: this change brings version 2 of PROG:ZR_PAR ahead of K4DK900805, which is imported later and overwrites it with the older version 1 | sequence|PROG:ZR_PAR|K4DK900805",
        "BLOCK | downgrade | PROG:ZR_DWN | - | K4DK900806 | Downgrade: K4Q has version 3 of PROG:ZR_DWN (from K4DK900806); this change carries the older version 2 | downgrade|PROG:ZR_DWN",
        "WARN | parallel_collision | PROG:ZR_DEP | - | K4DK900811 | K4DK900811 (LENA) also carries PROG:ZR_DEP and is released but not in the planned import queue; whichever is imported last wins | parallel_collision|PROG:ZR_DEP|K4DK900811",
        "WARN | parallel_collision | PROG:ZR_PAR | - | K4DK900801 | K4DK900801 (LENA) also carries PROG:ZR_PAR and is still open (modifiable); whichever is imported last wins | parallel_collision|PROG:ZR_PAR|K4DK900801",
        "WARN | parallel_collision | PROG:ZR_PAR | - | K4DK900802 | K4DK900802 (LENA) also carries PROG:ZR_PAR and is still open (modifiable); whichever is imported last wins | parallel_collision|PROG:ZR_PAR|K4DK900802",
        "WARN | parallel_collision | PROG:ZR_PAR | - | K4DK900803 | K4DK900803 (LENA) also carries PROG:ZR_PAR and is released but not in the planned import queue; whichever is imported last wins | parallel_collision|PROG:ZR_PAR|K4DK900803",
      ]
    `);
  });
});

describe("customizing_conflict", () => {
  it("blocks different values for the same key in flight and warns on overwriting direct maintenance", () => {
    const L = landscape(
      [],
      [
        tr(CHANGE, [], {
          customizing: [
            { table: "zsd_cust", key: "A", values: { B: "2", A: "1" } },
            { table: "ZSD_CUST", key: "B", values: { X: "1", Y: "2", Z: "3" } },
          ],
        }),
        tr("K4DK900901", [], {
          customizing: [
            { table: "ZSD_CUST", key: "Z", values: { A: "0" } },
            { table: "ZSD_CUST", key: "A", values: { A: "1", B: "2" } },
          ],
        }),
        tr("K4DK900902", [], {
          author: "PRIYA",
          customizing: [{ table: "Zsd_Cust", key: "B", values: { Z: "9", Y: "2", W: "5" } }],
        }),
        tr("K4DK900903", [], {
          imported: { K4Q: { rc: 0 } },
          customizing: [{ table: "ZSD_CUST", key: "B", values: { X: "0" } }],
        }),
      ],
      withTarget(
        state({}, [
          { table: "ZSD_CUST", key: "A", values: { A: "9" }, direct: false },
          { table: "ZOTHER", key: "A", values: {}, direct: true },
          { table: "ZSD_CUST", key: "Q", values: {}, direct: true },
          { table: "zsd_cust", key: "B", values: { Z: "3", Y: "2", X: "1" }, direct: true },
          { table: "ZSD_CUST", key: "A", values: { A: "1", B: "3" }, direct: true },
        ]),
      ),
    );
    expect(gate(L, CHANGE, ["customizing_conflict"])).toMatchInlineSnapshot(`
      [
        "BLOCK | customizing_conflict | TABL:ZSD_CUST | - | K4DK900902 | K4DK900902 (PRIYA) writes ZSD_CUST key B with different values (W: 5 vs (none), X: (none) vs 1, Z: 9 vs 3) | customizing_conflict|ZSD_CUST|B|K4DK900902",
        "WARN | customizing_conflict | TABL:ZSD_CUST | - | - | ZSD_CUST key A was maintained directly in K4Q; this change overwrites it (B: 3 vs 2) | customizing_conflict|direct|ZSD_CUST|A",
      ]
    `);
  });
});

describe("deleted_referenced", () => {
  const only: GateCheckId[] = ["deleted_referenced"];

  it("blocks deleting an object code still references, with each reference", () => {
    const L = landscape(
      [
        obj("CLAS:ZCL_DEL", [{ v: 1, source: staticClass("ZCL_DEL", ["run"]) }]),
        obj("PROG:ZR_PLAIN_USER", [
          {
            v: 1,
            ...src("ZR_PLAIN_USER", ["DATA lo_del TYPE REF TO zcl_del.", "DATA(lv_a) = zcl_del=>run( )."]),
          },
        ]),
        obj("PROG:ZR_MEMBER_USER", [
          {
            v: 1,
            ...src("ZR_MEMBER_USER", ["DATA(lv_a) = zcl_del=>run( ).", "DATA(lv_b) = zcl_del=>run( )."]),
          },
        ]),
        obj("PROG:ZR_SAME_LINE", [
          { v: 1, ...src("ZR_SAME_LINE", ["DATA lo_a TYPE REF TO zcl_del. DATA lo_b TYPE REF TO zcl_del."]) },
        ]),
        obj("PROG:ZR_TOOL", [{ v: 1, ...src("ZR_TOOL", ["WRITE / 1."]) }]),
        obj("FUNC:ZR_TOOL", [
          { v: 1, attrs: { group: "ZSD_TOOLS" }, source: "FUNCTION zr_tool.\nENDFUNCTION.\n" },
        ]),
        obj("PROG:ZR_TOOL2", [{ v: 1, ...src("ZR_TOOL2", ["WRITE / 1."]) }]),
        obj("PROG:ZR_CALLER", [
          { v: 1, ...src("ZR_CALLER", ["CALL FUNCTION 'ZR_TOOL'.", "CALL FUNCTION 'ZR_TOOL2'."]) },
        ]),
        obj("DTEL:ZSD_X", [{ v: 1, ...dtel({ type: "CHAR", length: 1 }) }]),
        obj("TABL:ZSD_X", [{ v: 1, ...table([{ name: "F", type: "CHAR", length: 1 }]) }]),
        obj("PROG:ZR_TYPE_USER", [{ v: 1, ...src("ZR_TYPE_USER", ["DATA ls_x TYPE zsd_x."]) }]),
      ],
      [tr(CHANGE, [del("CLAS:ZCL_DEL"), del("PROG:ZR_TOOL"), del("PROG:ZR_TOOL2"), del("DTEL:ZSD_X")])],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | deleted_referenced | CLAS:ZCL_DEL | - | PROG:ZR_PLAIN_USER | CLAS:ZCL_DEL is deleted but still referenced by PROG:ZR_PLAIN_USER, PROG:ZR_MEMBER_USER, PROG:ZR_SAME_LINE | deleted_referenced|CLAS:ZCL_DEL",
        "BLOCK | deleted_referenced | PROG:ZR_MEMBER_USER | 4 | CLAS:ZCL_DEL | References CLAS:ZCL_DEL, which this change deletes | deleted_referenced|PROG:ZR_MEMBER_USER|CLAS:ZCL_DEL",
        "BLOCK | deleted_referenced | PROG:ZR_MEMBER_USER | 5 | CLAS:ZCL_DEL | References CLAS:ZCL_DEL, which this change deletes | deleted_referenced|PROG:ZR_MEMBER_USER|CLAS:ZCL_DEL",
        "BLOCK | deleted_referenced | PROG:ZR_PLAIN_USER | 4 | CLAS:ZCL_DEL | References CLAS:ZCL_DEL, which this change deletes | deleted_referenced|PROG:ZR_PLAIN_USER|CLAS:ZCL_DEL",
        "BLOCK | deleted_referenced | PROG:ZR_SAME_LINE | 4 | CLAS:ZCL_DEL | References CLAS:ZCL_DEL, which this change deletes | deleted_referenced|PROG:ZR_SAME_LINE|CLAS:ZCL_DEL",
      ]
    `);
  });

  it("lists the first five users and counts the rest", () => {
    const users = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) =>
        obj(`PROG:ZR_${prefix}${i + 1}`, [
          { v: 1, ...src(`ZR_${prefix}${i + 1}`, [`DATA lo TYPE REF TO zcl_${prefix.toLowerCase()}.`]) },
        ]),
      );
    const L = landscape(
      [
        obj("CLAS:ZCL_MANY", [{ v: 1, source: staticClass("ZCL_MANY", ["run"]) }]),
        obj("CLAS:ZCL_FIVE", [{ v: 1, source: staticClass("ZCL_FIVE", ["run"]) }]),
        ...users("MANY", 7),
        ...users("FIVE", 5),
      ],
      [tr(CHANGE, [del("CLAS:ZCL_MANY"), del("CLAS:ZCL_FIVE")])],
    );
    const top = runGate(L, { change: CHANGE, target: "K4Q" }, { only })
      .findings.filter((f) => f.object?.startsWith("CLAS:"))
      .map((f) => f.message);
    expect(top).toMatchInlineSnapshot(`
      [
        "CLAS:ZCL_FIVE is deleted but still referenced by PROG:ZR_FIVE1, PROG:ZR_FIVE2, PROG:ZR_FIVE3, PROG:ZR_FIVE4, PROG:ZR_FIVE5",
        "CLAS:ZCL_MANY is deleted but still referenced by PROG:ZR_MANY1, PROG:ZR_MANY2, PROG:ZR_MANY3, PROG:ZR_MANY4, PROG:ZR_MANY5 and 2 more",
      ]
    `);
  });

  it("warns before deleting a remote-enabled function module", () => {
    const fm = (name: string, attrs?: ObjectAttrs) =>
      obj(`FUNC:${name}`, [
        { v: 1, ...(attrs ? { attrs } : {}), source: `FUNCTION ${name.toLowerCase()}.\nENDFUNCTION.\n` },
      ]);
    const L = landscape(
      [
        fm("Z_RFC", { group: "ZSD_API", rfc: true }),
        fm("Z_NORFC", { group: "ZSD_API" }),
        fm("Z_NOATTRS"),
        obj("PROG:ZR_RFCATTR", [{ v: 1, attrs: { rfc: true }, ...src("ZR_RFCATTR", ["WRITE / 1."]) }]),
      ],
      [
        tr(CHANGE, [
          del("FUNC:Z_RFC"),
          del("FUNC:Z_NORFC"),
          del("FUNC:Z_NOATTRS"),
          del("PROG:ZR_RFCATTR"),
          del("FUNC:Z_NOT_THERE"),
        ]),
      ],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "WARN | deleted_referenced | FUNC:Z_RFC | - | - | FUNC:Z_RFC is remote-enabled; callers in other systems can't be checked before it is deleted | deleted_referenced|FUNC:Z_RFC|rfc",
      ]
    `);
  });
});

describe("code_rules", () => {
  const only: GateCheckId[] = ["code_rules"];

  it("marks hits the target's version already has, one for one", () => {
    const L = landscape(
      [
        changed(
          "PROG:ZR_RULES",
          src("ZR_RULES", ["BREAK-POINT."]),
          src("ZR_RULES", ["BREAK-POINT.", "BREAK-POINT.", "EXEC SQL.", "ENDEXEC."]),
        ),
        changed("PROG:ZR_NEWRULES", undefined, src("ZR_NEWRULES", ["BREAK-POINT."])),
        changed("TABL:ZSD_RULES", table([MANDT]), table([MANDT, KUNNR])),
      ],
      [
        tr(CHANGE, [
          mod("PROG:ZR_RULES", 2),
          mod("PROG:ZR_NEWRULES", 2),
          mod("TABL:ZSD_RULES", 2),
          del("PROG:ZR_GONE_RULES"),
        ]),
      ],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | code_rules | PROG:ZR_NEWRULES | 4 | - | Hard-coded breakpoint | code_rules|PROG:ZR_NEWRULES|breakpoint|BREAK - POINT | rule=breakpoint",
        "BLOCK | code_rules | PROG:ZR_RULES | 5 | - | Hard-coded breakpoint | code_rules|PROG:ZR_RULES|breakpoint|BREAK - POINT | rule=breakpoint",
        "WARN | code_rules | PROG:ZR_RULES | 6 | - | Native SQL (EXEC SQL) bypasses the database interface | code_rules|PROG:ZR_RULES|native_sql|EXEC SQL | rule=native_sql",
        "INFO | code_rules | PROG:ZR_RULES | 4 | - | Hard-coded breakpoint (already in the target before this change) | code_rules|PROG:ZR_RULES|breakpoint|BREAK - POINT | rule=breakpoint",
      ]
    `);
  });

  it("treats a function module's importing and changing parameters as input, and wants AUTHORITY-CHECK when remote-enabled", () => {
    const fmSource = (body: string[]) =>
      ["FUNCTION z_rules_fm.", ...body.map((b) => `  ${b}`), "ENDFUNCTION.", ""].join("\n");
    const params: FuncParam[] = [
      { kind: "importing", name: "WHERE_IN" },
      { kind: "changing", name: "where_chg" },
      { kind: "exporting", name: "WHERE_OUT" },
      { kind: "raising", name: "WHERE_RAISE" },
    ];
    const attrs: ObjectAttrs = { group: "ZSD_API", rfc: true, params };
    const L = landscape(
      [
        changed(
          "FUNC:Z_RULES_FM",
          { attrs, source: fmSource(["AUTHORITY-CHECK OBJECT 'S_RFC' ID 'ACTVT' FIELD '16'."]) },
          {
            attrs,
            source: fmSource([
              "DATA lt_rows TYPE STANDARD TABLE OF zsd_cond.",
              "SELECT * FROM zsd_cond INTO TABLE lt_rows WHERE (where_in).",
              "SELECT * FROM zsd_cond INTO TABLE lt_rows WHERE (where_chg).",
              "SELECT * FROM zsd_cond INTO TABLE lt_rows WHERE (where_out).",
              "SELECT * FROM zsd_cond INTO TABLE lt_rows WHERE (where_raise).",
            ]),
          },
        ),
        changed("PROG:ZR_RFCPROG", src("ZR_RFCPROG", ["WRITE / 1."]), {
          attrs: { rfc: true },
          ...src("ZR_RFCPROG", [
            "DATA lt_rows TYPE STANDARD TABLE OF zsd_cond.",
            "SELECT * FROM zsd_cond INTO TABLE lt_rows WHERE (where_in).",
          ]),
        }),
        changed(
          "FUNC:Z_BARE_FM",
          { source: "FUNCTION z_bare_fm.\nENDFUNCTION.\n" },
          { source: "FUNCTION z_bare_fm.\n  BREAK-POINT.\nENDFUNCTION.\n" },
        ),
      ],
      [tr(CHANGE, [mod("FUNC:Z_RULES_FM", 2), mod("PROG:ZR_RFCPROG", 2), mod("FUNC:Z_BARE_FM", 2)])],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | code_rules | FUNC:Z_BARE_FM | 2 | - | Hard-coded breakpoint | code_rules|FUNC:Z_BARE_FM|breakpoint|BREAK - POINT | rule=breakpoint",
        "BLOCK | code_rules | FUNC:Z_RULES_FM | 1 | - | Remote-enabled function module without AUTHORITY-CHECK | code_rules|FUNC:Z_RULES_FM|rfc_no_authority | rule=rfc_no_authority",
        "BLOCK | code_rules | FUNC:Z_RULES_FM | 3 | - | The dynamic WHERE clause (where_in) is built from input without escaping | code_rules|FUNC:Z_RULES_FM|dynamic_where|SELECT * FROM ZSD_COND INTO TABLE LT_ROWS WHERE ( WHERE_IN ) | rule=dynamic_where",
        "BLOCK | code_rules | FUNC:Z_RULES_FM | 4 | - | The dynamic WHERE clause (where_chg) is built from input without escaping | code_rules|FUNC:Z_RULES_FM|dynamic_where|SELECT * FROM ZSD_COND INTO TABLE LT_ROWS WHERE ( WHERE_CHG ) | rule=dynamic_where",
      ]
    `);
  });
});

describe("code_rules: escaped parameter names", () => {
  // Found by set M (M-B10-003 and 10 more): `!ip_axid` in a METHODS statement is the parameter
  // `ip_axid`; the taint rule read it as `!IP_AXID` and only caught inputs by their prefix.
  it("treats `!name` parameters as the method's input", () => {
    const source = [
      "CLASS zcl_rules_dyn DEFINITION PUBLIC CREATE PUBLIC.",
      "  PUBLIC SECTION.",
      "    METHODS find IMPORTING !ip_key TYPE string !key_text TYPE string.",
      "ENDCLASS.",
      "CLASS zcl_rules_dyn IMPLEMENTATION.",
      "  METHOD find.",
      "    DATA lt_rows TYPE STANDARD TABLE OF zsd_cond WITH DEFAULT KEY.",
      "    DATA lv_where TYPE string.",
      "    lv_where = |kunnr = '{ ip_key }'|.",
      "    SELECT * FROM zsd_cond INTO TABLE lt_rows WHERE (lv_where).",
      "    SELECT * FROM zsd_cond INTO TABLE lt_rows WHERE (key_text).",
      "  ENDMETHOD.",
      "ENDCLASS.",
    ].join("\n");
    expect(scanCodeRules(source).map((h) => `${h.rule}:${h.line}`)).toEqual([
      "dynamic_where:10",
      "dynamic_where:11",
    ]);
  });
});

describe("code_rules: secrets hidden from a reviewer (set A)", () => {
  const method = (body: string[]) =>
    [
      "CLASS zcl_rules_crm DEFINITION PUBLIC CREATE PUBLIC.",
      "  PUBLIC SECTION.",
      "    METHODS connect.",
      "ENDCLASS.",
      "CLASS zcl_rules_crm IMPLEMENTATION.",
      "  METHOD connect.",
      ...body.map((b) => `    ${b}`),
      "  ENDMETHOD.",
      "ENDCLASS.",
    ].join("\n");
  const secrets = (body: string[]) =>
    scanCodeRules(method(body))
      .filter((h) => h.rule === "secret")
      .map((h) => `${h.line} ${h.message}`);

  it("follows a literal through a neutral variable into a credential parameter (A-069)", () => {
    expect(
      secrets([
        "DATA(lv_cfg) = `Kestrel#2026!`.",
        "lo_http->authenticate( username = `KST_CRM_SYNC` password = lv_cfg ).",
      ]),
    ).toEqual(["7 Hard-coded credential (literal into credential parameter)"]);
  });

  it("finds a literal wrapped in a function call assigned to a credential name (A-074)", () => {
    expect(secrets(["DATA(lv_token) = reverse( '!6202#lertseK' )."])).toEqual([
      "7 Hard-coded credential (literal in expression)",
    ]);
  });

  it("finds a credential written into a comment, not a word or placeholder (A-080)", () => {
    expect(
      secrets([
        '" CRM login KST_CRM_SYNC, password: Kestrel#2026!',
        '" password: <from STRUST>',
        "* the password: required for the sync",
        "* Password rules: at least 12 characters",
      ]),
    ).toEqual(["7 Hard-coded credential (comment credential)"]);
  });
});

describe("syntax_target", () => {
  const only: GateCheckId[] = ["syntax_target"];

  it("reports a changed object's new error without calling it a caller", () => {
    const L = landscape(
      [
        obj("TABL:ZSD_COND", [{ v: 1, ...table(COND_FIELDS()) }]),
        changed(
          "PROG:ZR_SQL",
          src("ZR_SQL", ["SELECT kunnr FROM zsd_cond INTO TABLE @DATA(lt_rows) WHERE amount > 0."]),
          src("ZR_SQL", ["SELECT kunnr FROM zsd_cond INTO TABLE @DATA(lt_rows) WHERE zz_typo = 'X'."]),
        ),
        changed("PROG:ZR_OK", src("ZR_OK", ["WRITE / 1."]), src("ZR_OK", ["WRITE / 2."])),
      ],
      [tr(CHANGE, [mod("PROG:ZR_SQL", 2), mod("PROG:ZR_OK", 2)])],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | syntax_target | PROG:ZR_SQL | 4 | - | Syntax error in K4Q: Column "ZZ_TYPO" is not in ZSD_COND | syntax_target|PROG:ZR_SQL|sql_column|ZSD_COND~ZZ_TYPO|SELECT KUNNR FROM ZSD_COND INTO TABLE @ DATA ( LT_ROWS ) WHERE ZZ_TYPO = '_' | rule=sql_column",
      ]
    `);
  });

  it("checks users of tables that include a changed structure, and leaves their old errors alone", () => {
    const L = landscape(
      [
        changed(
          "TABL:ZSD_INC",
          table(
            [
              { name: "ZZ_INC_A", type: "CHAR", length: 1 },
              { name: "ZZ_INC_B", type: "CHAR", length: 1 },
            ],
            { tabclass: "INTTAB" },
          ),
          table([{ name: "ZZ_INC_A", type: "CHAR", length: 1 }], { tabclass: "INTTAB" }),
        ),
        obj("TABL:ZSD_HOST", [{ v: 1, ...table([MANDT, KUNNR, { name: ".INCLUDE", rollname: "ZSD_INC" }]) }]),
        obj("PROG:ZR_HOST_USER", [
          {
            v: 1,
            ...src("ZR_HOST_USER", [
              "SELECT kunnr FROM zsd_host INTO TABLE @DATA(lt_rows) WHERE zz_inc_b = 'X'.",
            ]),
          },
        ]),
        obj("PROG:ZR_OLD_BAD", [
          {
            v: 1,
            ...src("ZR_OLD_BAD", [
              "SELECT kunnr FROM zsd_host INTO TABLE @DATA(lt_rows) WHERE zz_typo = 'X'.",
            ]),
          },
        ]),
      ],
      [tr(CHANGE, [mod("TABL:ZSD_INC", 2)])],
    );
    expect(gate(L, CHANGE, only)).toMatchInlineSnapshot(`
      [
        "BLOCK | syntax_target | PROG:ZR_HOST_USER | 4 | - | Syntax error in K4Q (not in the change: a caller or dependent): Column "ZZ_INC_B" is not in ZSD_HOST | syntax_target|PROG:ZR_HOST_USER|sql_column|ZSD_HOST~ZZ_INC_B|SELECT KUNNR FROM ZSD_HOST INTO TABLE @ DATA ( LT_ROWS ) WHERE ZZ_INC_B = '_' | rule=sql_column",
      ]
    `);
  });
});
