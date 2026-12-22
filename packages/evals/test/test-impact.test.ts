import { type ChangeSet, LandscapeIndex, testImpact, unitSkeletons } from "@triage/core";
import { describe, expect, it } from "vitest";
import { demoLandscape } from "../src/demo";

const L = demoLandscape();
const idx = new LandscapeIndex(L);
const change = (id: string) => idx.transport(id);
const unit = "unit:CLAS:ZCHECK#LTC_SMOKE";
const pricing = ["SD-CAMPAIGN", "SD-ORDER", "SD-PRICE", "SD-REPORT"];
const discounts = ["SD-AUTH", "SD-DISCOUNT", "SD-LIMIT"];
const report = ["SD-REPORT", "SD-ORDER"];
const classSource = (name: string, ref: string) =>
  "CLASS " +
  name +
  " DEFINITION PUBLIC. PUBLIC SECTION. DATA dep TYPE REF TO " +
  ref +
  ". ENDCLASS. CLASS " +
  name +
  " IMPLEMENTATION. ENDCLASS.";
const include =
  "CLASS ltc_smoke DEFINITION FINAL FOR TESTING DURATION SHORT RISK LEVEL HARMLESS. PRIVATE SECTION. METHODS works FOR TESTING. ENDCLASS. CLASS ltc_smoke IMPLEMENTATION. METHOD works. DATA instance TYPE REF TO zbridge. ENDMETHOD. ENDCLASS.";
const extra = new LandscapeIndex({
  ...L,
  objects: [
    ...L.objects,
    { key: "CLAS:ZROOT", package: "Z", versions: [{ v: 1, source: classSource("zroot", "zbridge") }] },
    { key: "CLAS:ZBRIDGE", package: "Z", versions: [{ v: 1, source: classSource("zbridge", "zroot") }] },
    {
      key: "CLAS:ZCHECK",
      package: "Z",
      versions: [
        {
          v: 1,
          files: {
            "zcheck.clas.abap": classSource("zcheck", "zother"),
            "zcheck.clas.testclasses.abap": include,
          },
        },
        { v: 2, source: include.replaceAll("ltc_smoke", "ltc_new") },
      ],
    },
    {
      key: "CLAS:ZOTHER",
      package: "Z",
      versions: [
        { v: 1, source: '" CLASS fake DEFINITION FOR TESTING.\n' + classSource("zother", "zunused") },
      ],
    },
  ],
  state: {
    ...L.state,
    K4P: {
      objects: {
        ...L.state.K4P?.objects,
        "CLAS:ZROOT": 1,
        "CLAS:ZBRIDGE": 1,
        "CLAS:ZCHECK": 1,
        "CLAS:ZOTHER": 1,
      },
      customizing: [],
      all: 1,
    },
  },
});
const item = (key: string, v = 1): ChangeSet => ({
  ...change("K4DK900224"),
  items: [{ key, v, op: v ? "modify" : "delete" }],
});
const custom: ChangeSet = {
  ...item(""),
  items: [],
  customizing: [{ table: "zsd_price_cond", key: "100", values: {} }],
};
const cases: Array<[string, LandscapeIndex, ChangeSet[], string[]]> = [
  ["report and transaction", idx, [change("K4DK900231")], report],
  ["pricing class through report", idx, [change("K4DK900224")], pricing],
  ["discount controls", idx, [change("K4DK900240")], discounts],
  ["posting isolation", idx, [change("K4DK900592")], ["FI-POST"]],
  ["pricing replication", idx, [change("com.kestrel.pricing")], ["CPI-SYNC"]],
  ["unmapped sidecar", idx, [change("kestrel.pricing-1.5.0")], []],
  [
    "combined suite",
    idx,
    [change("K4DK900224"), change("K4DK900231"), change("K4DK900240")],
    [...pricing, ...discounts],
  ],
  ["cross stack", idx, [change("K4DK900231"), change("com.kestrel.pricing")], [...report, "CPI-SYNC"]],
  ["direct transaction", idx, [item("TRAN:ZSD_PRICING")], ["SD-ORDER"]],
  ["removed report", idx, [item("PROG:ZR_SD_PRICING", 0)], report],
  ["removed class uses old edges", idx, [item("CLAS:ZCL_SD_PRICING", 0)], pricing],
  // Both ZCL_SD_PRICING and ZR_SD_DISCOUNT_RUN select from ZSD_PRICE_COND.
  ["customizing through table", idx, [custom], [...pricing, ...discounts]],
  ["unrelated table", idx, [item("TABL:ZUNUSED")], []],
  ["test include on owner", extra, [item("CLAS:ZCHECK")], [unit]],
  ["test includes reference", extra, [item("CLAS:ZBRIDGE")], [unit]],
  ["transitive cycle", extra, [item("CLAS:ZROOT")], [unit]],
  ["non-test owner consumed by test", extra, [item("CLAS:ZOTHER")], [unit]],
  ["replacement class", extra, [item("CLAS:ZCHECK", 2)], ["unit:CLAS:ZCHECK#LTC_NEW"]],
  ["deleted test has no executable", extra, [item("CLAS:ZCHECK", 0)], []],
  [
    "combined with shared consumers",
    extra,
    [item("CLAS:ZROOT"), item("CLAS:ZBRIDGE"), item("PROG:ZR_SD_PRICING")],
    [...report, unit],
  ],
];
describe("P13 test impact goldens", () => {
  const results = cases.map(([name, index, changes, expected]) => ({
    name,
    expected,
    found: testImpact(index, changes, "K4P").tests.map((t) => t.id),
  }));
  it.each(results)("$name", ({ expected, found }) => expect(found.sort()).toEqual([...expected].sort()));
  it("recovers at least 99% of independently labelled affected tests", () => {
    expect(results).toHaveLength(20);
    const expected = results.flatMap((r) => r.expected).length;
    const hits = results.reduce((n, r) => n + r.expected.filter((id) => r.found.includes(id)).length, 0);
    console.log("P13 test-impact recall", hits, "/", expected);
    expect(hits / expected).toBeGreaterThanOrEqual(0.99);
  });
  it("checks only changed methods and leaves assertions failing until completed", () => {
    const list = unitSkeletons(idx, change("K4DK900224"), "K4P");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ method: "ZCL_SD_PRICING=>APPLY_CAMPAIGN", issues: [] });
    expect(list[0]?.code).toContain("cl_abap_unit_assert=>fail");
    expect(unitSkeletons(extra, item("CLAS:ZCHECK", 2), "K4P")).toEqual([]);
  });
  it("detects changed declarations even if the implementation stays identical", () => {
    const key = "CLAS:ZCL_SD_PRICING";
    const base = idx.version(key, 1)?.source ?? "";
    const local = new LandscapeIndex({
      ...L,
      objects: L.objects.map((o) =>
        o.key !== key
          ? o
          : {
              ...o,
              versions: [
                { v: 1, source: base },
                { v: 2, source: base.replace("TYPE matnr", "TYPE matnr OPTIONAL") },
              ],
            },
      ),
    });
    expect(unitSkeletons(local, change("K4DK900224"), "K4P").map((s) => s.method)).toEqual([
      "ZCL_SD_PRICING=>GET_PRICE",
    ]);
  });
  it("solves overlapping coverage where the largest single test gives a worse suite", () => {
    const catalog = [["a", "b", "c", "d"], ["a", "b", "e"], ["c", "d", "f"], ["e"], ["f"]].map(
      (covers, i) => ({ id: String(i), title: "Check " + i, covers, objects: ["PROG:ZR_SD_PRICING"] }),
    );
    const local = new LandscapeIndex({ ...L, config: { ...L.config, testCatalog: catalog } });
    const suite = testImpact(local, [change("K4DK900231")], "K4P");
    expect(suite.tests.map((t) => t.id)).toEqual(["1", "2"]);
  });
  it("selects the same seven pricing checks in a 240-test catalog in either order", () => {
    const pricingCatalog = L.config.testCatalog ?? [];
    const other = Array.from({ length: 240 - pricingCatalog.length }, (_, i) => ({
      id: "WAREHOUSE-" + i,
      title: "Warehouse process " + i,
      objects: ["PROG:Z_WM_" + i],
      covers: ["wm-" + i],
    }));
    const catalog = [...pricingCatalog, ...other];
    const bundle = ["K4DK900224", "K4DK900231", "K4DK900240"].map(change);
    for (const testCatalog of [catalog, [...catalog].reverse()]) {
      const local = new LandscapeIndex({ ...L, config: { ...L.config, testCatalog } });
      const suite = testImpact(local, bundle, "K4P");
      expect(suite.total).toBe(240);
      expect(suite.tests.map((t) => t.id)).toEqual([...pricing, ...discounts].sort());
    }
  });
});
