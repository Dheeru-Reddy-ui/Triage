import { describe, expect, it } from "vitest";
import { blastRadius, syntheticUsage } from "../src/planner/blast";
import { hero, T224, T231 } from "./support/build";

describe("blastRadius", () => {
  it("follows the where-used graph from a change to its entry points", () => {
    const b = blastRadius(hero(), { system: "K4P", change: T224 });
    expect(b.roots).toEqual(["CLAS:ZCL_SD_PRICING"]);
    expect(b.affected.map((n) => [n.key, n.depth])).toEqual([
      ["FUNC:Z_SD_GET_PRICE", 1],
      ["PROG:ZR_SD_PRICING", 1],
      ["IFLW:PRICING_SYNC", 2],
      ["TRAN:ZSD_PRICING", 2],
    ]);
    expect(b.affected.find((n) => n.key === "TRAN:ZSD_PRICING")?.path).toEqual([
      "CLAS:ZCL_SD_PRICING",
      "PROG:ZR_SD_PRICING",
      "TRAN:ZSD_PRICING",
    ]);
    expect(b.entryPoints.program.map((n) => n.key)).toEqual(["PROG:ZR_SD_PRICING"]);
    expect(b.entryPoints.transaction.map((n) => [n.key, n.usage30d])).toEqual([
      ["TRAN:ZSD_PRICING", syntheticUsage("K4P", "ZSD_PRICING")],
    ]);
    expect(b.entryPoints.iflow.map((n) => n.key)).toEqual(["IFLW:PRICING_SYNC"]);
    expect(b.entryPoints.fiori_app).toEqual([]);
    expect(b.usage30d).toBe(syntheticUsage("K4P", "ZSD_PRICING"));
    expect(b.usageSynthetic).toBe(true);
  });

  it("reaches Fiori apps through CDS views and service definitions", () => {
    const b = blastRadius(hero(), { system: "K4P", objects: ["TABL:ZSD_PRICE_COND"] });
    expect(b.affected.map((n) => [n.key, n.depth])).toEqual([
      ["DDLS:ZI_SD_PRICE", 1],
      ["SRVD:ZUI_SD_PRICE", 2],
      ["SRVB:ZUI_SD_PRICE_O4", 3],
    ]);
    expect(b.entryPoints.fiori_app.map((n) => n.key)).toEqual(["SRVB:ZUI_SD_PRICE_O4"]);
    expect(b.usage30d).toBe(0);
  });

  it("stops at the depth asked for", () => {
    const b = blastRadius(hero(), { system: "K4P", change: T224, maxDepth: 1 });
    expect(b.affected.map((n) => n.key)).toEqual(["FUNC:Z_SD_GET_PRICE", "PROG:ZR_SD_PRICING"]);
  });

  it("counts a changed report as an entry point itself", () => {
    const b = blastRadius(hero(), { system: "K4P", change: T231 });
    expect(b.roots).toEqual(["PROG:ZR_SD_PRICING"]);
    expect(b.entryPoints.program.map((n) => [n.key, n.depth])).toEqual([["PROG:ZR_SD_PRICING", 0]]);
    expect(b.entryPoints.transaction.map((n) => [n.key, n.depth])).toEqual([["TRAN:ZSD_PRICING", 1]]);
  });

  it("rejects an unknown system", () => {
    expect(() => blastRadius(hero(), { system: "K4X", objects: [] })).toThrow("unknown system K4X");
  });
});

describe("syntheticUsage", () => {
  it("is seeded per system and transaction, from 50 to 5,000", () => {
    expect(syntheticUsage("K4P", "zsd_pricing")).toBe(syntheticUsage("K4P", "ZSD_PRICING"));
    const values = ["VA01", "VA02", "ZSD_PRICING", "ME21N", "FB01"].flatMap((t) =>
      ["K4Q", "K4P"].map((s) => syntheticUsage(s, t)),
    );
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(50);
      expect(v).toBeLessThanOrEqual(5000);
    }
    expect(new Set(values).size).toBeGreaterThan(5);
  });
});
