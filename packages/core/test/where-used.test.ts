import { describe, expect, it } from "vitest";
import { buildWhereUsed, cdsRefs, objectRefs } from "../src/graph/where-used";
import { LandscapeIndex } from "../src/model/landscape";
import { hero } from "./support/build";

describe("cdsRefs", () => {
  it("finds data sources, associations, compositions and projections, with lines", () => {
    const src = [
      "define root view entity ZI_SD_ORDER",
      "  as select from zsd_order as o",
      "    inner join zsd_item as i on i.order_id = o.order_id",
      "  association [0..1] to ZI_SD_CUSTOMER as _customer on _customer.kunnr = o.kunnr",
      "  composition [0..*] of ZI_SD_ITEM as _items",
      "  association to exact one ZI_SD_STATUS as _status on _status.id = o.status",
      "{",
      "  key o.order_id,",
      "  'from zsd_in_string' as label,",
      "  _customer",
      "}",
      "/* join zsd_in_block_comment */",
      "// from zsd_in_line_comment",
    ].join("\n");
    expect(cdsRefs(src)).toEqual([
      { kind: "table", name: "ZSD_ORDER", line: 2 },
      { kind: "table", name: "ZSD_ITEM", line: 3 },
      { kind: "table", name: "ZI_SD_CUSTOMER", line: 4 },
      { kind: "table", name: "ZI_SD_ITEM", line: 5 },
      { kind: "table", name: "ZI_SD_STATUS", line: 6 },
    ]);
  });

  it("finds projections and exposed entities", () => {
    expect(
      cdsRefs(
        "define root view entity ZC_SD_ORDER\n  provider contract transactional_query\n  as projection on ZI_SD_ORDER\n{ key order_id }",
      ),
    ).toEqual([{ kind: "table", name: "ZI_SD_ORDER", line: 3 }]);
    expect(
      cdsRefs("define service ZUI_SD_ORDER {\n  expose ZC_SD_ORDER as Order;\n  expose ZI_SD_STATUS;\n}"),
    ).toEqual([
      { kind: "table", name: "ZC_SD_ORDER", line: 2 },
      { kind: "table", name: "ZI_SD_STATUS", line: 3 },
    ]);
  });
});

describe("objectRefs", () => {
  it("reads DDIC references", () => {
    expect(
      objectRefs("DTEL:ZSD_AMOUNT", { v: 1, ddic: { kind: "dataElement", domain: "zsd_amount" } }),
    ).toEqual([{ kind: "type", name: "ZSD_AMOUNT", line: 0 }]);
    expect(
      objectRefs("DTEL:ZSD_FLAG", { v: 1, ddic: { kind: "dataElement", type: "CHAR", length: 1 } }),
    ).toEqual([]);
    expect(
      objectRefs("TABL:ZSD_T", {
        v: 1,
        ddic: {
          kind: "table",
          fields: [
            { name: "MANDT", type: "CLNT", length: 3 },
            { name: "AMOUNT", rollname: "zsd_amount" },
          ],
        },
      }),
    ).toEqual([{ kind: "type", name: "ZSD_AMOUNT", line: 0 }]);
    expect(objectRefs("TTYP:ZSD_TT", { v: 1, ddic: { kind: "tableType", rowType: "zsd_t" } })).toEqual([
      { kind: "type", name: "ZSD_T", line: 0 },
    ]);
    expect(objectRefs("DOMA:ZSD_D", { v: 1, ddic: { kind: "domain", type: "CHAR", length: 1 } })).toEqual([]);
  });

  it("reads transactions, function parameters, services, bindings and iFlows", () => {
    expect(objectRefs("TRAN:ZSD", { v: 1, attrs: { program: "zr_sd" } })).toEqual([
      { kind: "program", name: "ZR_SD", line: 0 },
    ]);
    expect(
      objectRefs("FUNC:Z_F", {
        v: 1,
        attrs: {
          params: [
            { kind: "importing", name: "IV", type: "zsd_amount" },
            { kind: "exporting", name: "EV" },
          ],
        },
      }),
    ).toEqual([{ kind: "type", name: "ZSD_AMOUNT", line: 0 }]);
    expect(objectRefs("SRVD:ZUI", { v: 1, attrs: { exposes: ["zi_a", 7, "ZI_B"] } })).toEqual([
      { kind: "table", name: "ZI_A", line: 0 },
      { kind: "table", name: "ZI_B", line: 0 },
    ]);
    expect(objectRefs("SRVB:ZUI_O4", { v: 1, attrs: { service: "zui" } })).toEqual([
      { kind: "service", name: "ZUI", line: 0 },
    ]);
    expect(
      objectRefs("IFLW:SYNC", {
        v: 1,
        attrs: { calls: ["FUNC:z_f", "CLAS:ZCL_C", "TABL:ZT", "XXXX:Y", "no-key", 3] },
      }),
    ).toEqual([
      { kind: "function", name: "Z_F", line: 0 },
      { kind: "class", name: "ZCL_C", line: 0 },
      { kind: "table", name: "ZT", line: 0 },
    ]);
    expect(objectRefs("IFLW:EMPTY", { v: 1 })).toEqual([]);
    expect(objectRefs("TRAN:ZNONE", { v: 1 })).toEqual([]);
  });

  it("returns nothing for a deleted or missing version", () => {
    expect(objectRefs("TRAN:ZSD", { v: 2, deleted: true, attrs: { program: "ZR_SD" } })).toEqual([]);
    expect(objectRefs("TRAN:ZSD", undefined)).toEqual([]);
  });

  it("drops a class's references to its own local names but keeps its own name", () => {
    const refs = objectRefs("PROG:ZR_LOCAL", {
      v: 1,
      source:
        "REPORT zr_local.\nCLASS lcl_helper DEFINITION.\n  PUBLIC SECTION.\n    CLASS-METHODS run.\nENDCLASS.\nCLASS lcl_helper IMPLEMENTATION.\n  METHOD run.\n    zcl_sd_pricing=>describe( ).\n  ENDMETHOD.\nENDCLASS.\n\nSTART-OF-SELECTION.\n  lcl_helper=>run( ).\n",
    });
    expect(refs.map((r) => r.name)).toContain("ZCL_SD_PRICING");
    expect(refs.map((r) => r.name)).not.toContain("LCL_HELPER");
  });
});

describe("buildWhereUsed", () => {
  it("indexes use sites by the name they reference", () => {
    const idx = new LandscapeIndex(hero());
    const uses = buildWhereUsed(idx, idx.active("K4P"));
    const from = (name: string) => [...new Set((uses.get(name) ?? []).map((u) => u.from))].sort();
    expect(from("ZCL_SD_PRICING")).toEqual(["FUNC:Z_SD_GET_PRICE", "PROG:ZR_SD_PRICING"]);
    expect(from("ZR_SD_PRICING")).toEqual(["TRAN:ZSD_PRICING"]);
    expect(from("Z_SD_GET_PRICE")).toEqual(["IFLW:PRICING_SYNC"]);
    expect(from("ZSD_PRICE_COND")).toEqual(["DDLS:ZI_SD_PRICE"]);
    expect(from("ZI_SD_PRICE")).toEqual(["SRVD:ZUI_SD_PRICE"]);
    expect(from("ZUI_SD_PRICE")).toEqual(["SRVB:ZUI_SD_PRICE_O4"]);
    expect(uses.get("ZSD_PRICE_COND")?.[0]?.line).toBe(2);
    expect(uses.get("ZR_SD_PRICING")?.[0]?.line).toBeUndefined();
  });
});
