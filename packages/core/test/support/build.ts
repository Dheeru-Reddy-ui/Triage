import type {
  ChangeItem,
  ChangeSet,
  GateConfig,
  Landscape,
  ObjectVersion,
  RepoObject,
  SystemInfo,
  SystemState,
} from "../../src/model/types";

/**
 * Landscapes for unit tests, built in TypeScript so packages/core needs no YAML or loader. The
 * hero landscape is a small copy of the Kestrel demo: a report whose new version calls a method
 * that ships in another transport.
 */

const COMPONENTS = { SAP_BASIS: "758 SP02", S4CORE: "108 SP02" };

export function systems(): SystemInfo[] {
  return [
    { sid: "K4D", role: "DEV", client: "100", line: "N", components: { ...COMPONENTS } },
    { sid: "K4Q", role: "QAS", client: "200", line: "N", components: { ...COMPONENTS } },
    { sid: "K4P", role: "PRD", client: "300", line: "N", components: { ...COMPONENTS } },
  ];
}

export function obj(key: string, versions: ObjectVersion[], pkg = "ZKST_SD"): RepoObject {
  return { key, package: pkg, versions };
}

export const mod = (key: string, v: number): ChangeItem => ({ key, v, op: "modify" });
export const del = (key: string): ChangeItem => ({ key, op: "delete" });

export function tr(id: string, items: ChangeItem[], extra: Partial<ChangeSet> = {}): ChangeSet {
  return {
    id,
    kind: "transport",
    description: `${id}: pricing change for the December release`,
    ticket: "SD-1000",
    author: "LENA",
    status: "released",
    tasks: [{ id: `${id}T`, owner: "LENA", status: "released" }],
    items,
    customizing: [],
    imported: {},
    attributes: {},
    ...extra,
  };
}

export interface LandscapeOptions {
  state?: Record<string, SystemState>;
  config?: GateConfig;
  systems?: SystemInfo[];
}

export function landscape(
  objects: RepoObject[],
  transports: ChangeSet[] = [],
  opts: LandscapeOptions = {},
): Landscape {
  const state = (): SystemState => ({ all: 1, objects: {}, customizing: [] });
  return {
    systems: opts.systems ?? systems(),
    objects,
    transports,
    state: opts.state ?? { K4D: state(), K4Q: state(), K4P: state() },
    config: opts.config ?? {},
  };
}

/** A class with static methods `names`, each returning a constant plus calls to `calls`. */
export function staticClass(name: string, methods: string[], calls: string[] = []): string {
  const lower = name.toLowerCase();
  const defs = methods.map((m) => `    CLASS-METHODS ${m} RETURNING VALUE(rv) TYPE i.`).join("\n");
  const impls = methods
    .map((m, i) => {
      const body = i === 0 ? calls.map((c) => `    rv = rv + ${c}( ).`) : [];
      return [`  METHOD ${m}.`, `    rv = ${i + 1}.`, ...body, "  ENDMETHOD."].join("\n");
    })
    .join("\n");
  return `CLASS ${lower} DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
${defs}
ENDCLASS.

CLASS ${lower} IMPLEMENTATION.
${impls}
ENDCLASS.
`;
}

export const PRICING_V1 = `CLASS zcl_sd_pricing DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS get_price
      IMPORTING iv_qty          TYPE i
      RETURNING VALUE(rv_price) TYPE i.
ENDCLASS.

CLASS zcl_sd_pricing IMPLEMENTATION.
  METHOD get_price.
    rv_price = iv_qty * 10.
  ENDMETHOD.
ENDCLASS.
`;

export const PRICING_V2 = `CLASS zcl_sd_pricing DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS get_price
      IMPORTING iv_qty          TYPE i
      RETURNING VALUE(rv_price) TYPE i.
    METHODS apply_campaign
      IMPORTING iv_price        TYPE i
      RETURNING VALUE(rv_price) TYPE i.
ENDCLASS.

CLASS zcl_sd_pricing IMPLEMENTATION.
  METHOD get_price.
    rv_price = iv_qty * 10.
  ENDMETHOD.

  METHOD apply_campaign.
    rv_price = iv_price - iv_price DIV 20.
  ENDMETHOD.
ENDCLASS.
`;

export const REPORT_V1 = `REPORT zr_sd_pricing.

PARAMETERS p_qty TYPE i DEFAULT 1.

START-OF-SELECTION.
  DATA(lo_pricing) = NEW zcl_sd_pricing( ).
  DATA(lv_price) = lo_pricing->get_price( p_qty ).
  WRITE / lv_price.
`;

/** Line 8 calls the method that K4DK900224 ships. */
export const REPORT_V2 = `REPORT zr_sd_pricing.

PARAMETERS p_qty TYPE i DEFAULT 1.

START-OF-SELECTION.
  DATA(lo_pricing) = NEW zcl_sd_pricing( ).
  DATA(lv_price) = lo_pricing->get_price( p_qty ).
  lv_price = lo_pricing->apply_campaign( lv_price ).
  WRITE / lv_price.
`;

export const T224 = "K4DK900224";
export const T231 = "K4DK900231";

/** Objects of the hero landscape, every one at version 1 in every system. */
export function heroObjects(): RepoObject[] {
  return [
    obj("CLAS:ZCL_SD_PRICING", [
      { v: 1, source: PRICING_V1 },
      { v: 2, transport: T224, source: PRICING_V2 },
    ]),
    obj("PROG:ZR_SD_PRICING", [
      { v: 1, source: REPORT_V1 },
      { v: 2, transport: T231, source: REPORT_V2 },
    ]),
    obj("TRAN:ZSD_PRICING", [{ v: 1, attrs: { program: "ZR_SD_PRICING", description: "Customer pricing" } }]),
    obj(
      "FUNC:Z_SD_GET_PRICE",
      [
        {
          v: 1,
          attrs: {
            group: "ZSD_PRICING_API",
            params: [
              { kind: "importing", name: "IV_QTY", type: "INT4" },
              { kind: "exporting", name: "EV_PRICE", type: "INT4" },
            ],
          },
          source:
            "FUNCTION z_sd_get_price.\n  ev_price = NEW zcl_sd_pricing( )->get_price( iv_qty ).\nENDFUNCTION.\n",
        },
      ],
      "ZKST_SD_API",
    ),
    obj("IFLW:PRICING_SYNC", [{ v: 1, attrs: { calls: ["FUNC:Z_SD_GET_PRICE"] } }], "ZKST_CPI"),
    obj("TABL:ZSD_PRICE_COND", [
      {
        v: 1,
        ddic: {
          kind: "table",
          fields: [
            { name: "MANDT", type: "CLNT", length: 3, key: true },
            { name: "KUNNR", type: "CHAR", length: 10, key: true },
            { name: "AMOUNT", type: "DEC", length: 15, decimals: 2 },
          ],
        },
      },
    ]),
    obj("DDLS:ZI_SD_PRICE", [
      {
        v: 1,
        source:
          "define view entity ZI_SD_PRICE\n  as select from zsd_price_cond\n{\n  key kunnr,\n      amount\n}\n",
      },
    ]),
    obj("SRVD:ZUI_SD_PRICE", [
      { v: 1, source: "define service ZUI_SD_PRICE {\n  expose ZI_SD_PRICE as Price;\n}\n" },
    ]),
    obj("SRVB:ZUI_SD_PRICE_O4", [{ v: 1, attrs: { service: "ZUI_SD_PRICE" } }]),
  ];
}

export function heroTransports(): ChangeSet[] {
  return [
    tr(T224, [mod("CLAS:ZCL_SD_PRICING", 2)], {
      exportedAt: "2026-12-12T16:00:00Z",
      description: "Pricing: campaign discount method",
    }),
    tr(T231, [mod("PROG:ZR_SD_PRICING", 2)], {
      exportedAt: "2026-12-13T09:00:00Z",
      author: "PRIYA",
      description: "Pricing report applies the campaign discount",
      tasks: [{ id: `${T231}T`, owner: "PRIYA", status: "released" }],
    }),
  ];
}

export function hero(opts: LandscapeOptions = {}): Landscape {
  return landscape(heroObjects(), heroTransports(), opts);
}

/** The hero landscape with changes applied to one transport. */
export function heroWith(id: string, patch: Partial<ChangeSet>, opts: LandscapeOptions = {}): Landscape {
  const L = hero(opts);
  return { ...L, transports: L.transports.map((t) => (t.id === id ? { ...t, ...patch } : t)) };
}
