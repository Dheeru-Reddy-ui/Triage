import { describe, expect, it } from "vitest";
import { nextTurn, statesParsed } from "../src/abap/workspace";
import { warmTarget } from "../src/gate";
import {
  defaultRoute,
  rollbackTo,
  simulateImports,
  simulateImportsAsync,
  whatIf,
} from "../src/planner/simulate";
import { hero, heroWith, landscape, mod, obj, staticClass, T224, T231, tr } from "./support/build";

const statusOf = (sim: ReturnType<typeof simulateImports>, sid: string) =>
  sim.systems.find((s) => s.system === sid)?.imports.map((i) => [i.transport, i.status, i.rc]);

describe("simulateImports", () => {
  it("predicts RC 8 for the report imported before the method it calls", () => {
    const sim = simulateImports(hero(), { order: [T231, T224], systems: ["K4P"] });
    expect(statusOf(sim, "K4P")).toEqual([
      [T231, "imported", 8],
      [T224, "imported", 0],
    ]);
    const report = sim.systems[0]?.imports[0];
    expect(report?.decision).toBe("BLOCK");
    expect(report?.blockers.map((b) => [b.check, b.object, b.line])).toEqual([
      ["missing_dependency", "PROG:ZR_SD_PRICING", 8],
      ["syntax_target", "PROG:ZR_SD_PRICING", 8],
    ]);
    expect(sim.maxRc).toBe(8);
  });

  it("parses each system once: later imports are checked against the parsed state", async () => {
    const L = hero();
    expect(await warmTarget(L, "K4Q")).toBeGreaterThan(0);
    await warmTarget(L, "K4P");
    const parses = statesParsed();
    const sim = simulateImports(L, { order: [T231, T224] });
    expect(statesParsed()).toBe(parses);
    // The same answer as the cold run above: the report before its method breaks, in both systems.
    expect(statusOf(sim, "K4Q")).toEqual([
      [T231, "imported", 8],
      [T224, "imported", 0],
    ]);
    expect(sim.maxRc).toBe(8);
  });

  it("predicts RC 0 for the planned order on the default route, with restore points", () => {
    const sim = simulateImports(hero(), { order: [T224, T231] });
    expect(sim.systems.map((s) => s.system)).toEqual(["K4Q", "K4P"]);
    expect(statusOf(sim, "K4Q")).toEqual([
      [T224, "imported", 0],
      [T231, "imported", 0],
    ]);
    expect(sim.maxRc).toBe(0);
    expect(sim.steps).toEqual([[T224], [T231]]);
    expect(sim.systems[1]?.imports[0]?.restorePoint).toEqual({
      id: `K4P:${T224}`,
      system: "K4P",
      transport: T224,
      objects: [{ key: "CLAS:ZCL_SD_PRICING", before: 1, after: 2 }],
      customizing: [],
    });
  });

  it("rolls back to a restore point: that import and every later one", () => {
    const sim = simulateImports(hero(), { order: [T224, T231], systems: ["K4P"] });
    expect(rollbackTo(sim, `K4P:${T224}`)).toEqual([
      { key: "CLAS:ZCL_SD_PRICING", version: 1 },
      { key: "PROG:ZR_SD_PRICING", version: 1 },
    ]);
    expect(rollbackTo(sim, `K4P:${T231}`)).toEqual([{ key: "PROG:ZR_SD_PRICING", version: 1 }]);
    expect(() => rollbackTo(sim, "K4Q:K4DK900224")).toThrow("unknown restore point K4Q:K4DK900224");
  });

  it("restores a new object to nothing", () => {
    const L = landscape(
      [
        obj("CLAS:ZCL_SD_NEW", [
          { v: 1, transport: "K4DK900800", source: staticClass("ZCL_SD_NEW", ["run"]) },
        ]),
      ],
      [tr("K4DK900800", [mod("CLAS:ZCL_SD_NEW", 1)])],
    );
    const sim = simulateImports(L, { order: ["K4DK900800"], systems: ["K4P"] });
    expect(sim.systems[0]?.imports[0]?.restorePoint?.objects).toEqual([
      { key: "CLAS:ZCL_SD_NEW", before: null, after: 1 },
    ]);
    expect(rollbackTo(sim, "K4P:K4DK900800")).toEqual([{ key: "CLAS:ZCL_SD_NEW", version: null }]);
  });

  it("leaves out transports already imported into the system", () => {
    const L = heroWith(T224, { imported: { K4P: { rc: 0, at: "2026-12-14T08:00:00Z" } } });
    const sim = simulateImports(L, { order: [T224, T231], systems: ["K4P"] });
    expect(statusOf(sim, "K4P")).toEqual([
      [T224, "already_imported", null],
      [T231, "imported", 0],
    ]);
  });

  it("records customizing values before an import", () => {
    const L = hero();
    L.state.K4P?.customizing.push({
      table: "ZSD_PRICE_CFG",
      key: "300/PR00",
      values: { RATE: "4" },
      direct: false,
    });
    L.transports.push(
      tr("K4DK900850", [], {
        customizing: [
          { table: "ZSD_PRICE_CFG", key: "300/PR00", values: { RATE: "5" } },
          { table: "ZSD_PRICE_CFG", key: "300/PR01", values: { RATE: "2" } },
        ],
      }),
    );
    const sim = simulateImports(L, { order: ["K4DK900850"], systems: ["K4P"] });
    expect(sim.systems[0]?.imports[0]?.restorePoint?.customizing).toEqual([
      { table: "ZSD_PRICE_CFG", key: "300/PR00", before: { RATE: "4" } },
      { table: "ZSD_PRICE_CFG", key: "300/PR01", before: null },
    ]);
  });

  it("imports a cycle in one run, where one transport at a time fails", () => {
    const L = landscape(
      [
        obj("CLAS:ZCL_SD_CYC_A", [
          {
            v: 1,
            transport: "K4DK900730",
            source: staticClass("ZCL_SD_CYC_A", ["a_one"], ["zcl_sd_cyc_b=>b_one"]),
          },
        ]),
        obj("CLAS:ZCL_SD_CYC_B", [
          {
            v: 1,
            transport: "K4DK900731",
            source: staticClass("ZCL_SD_CYC_B", ["b_one"], ["zcl_sd_cyc_a=>a_one"]),
          },
        ]),
      ],
      [
        tr("K4DK900730", [mod("CLAS:ZCL_SD_CYC_A", 1)], { exportedAt: "2026-12-13T09:00:00Z" }),
        tr("K4DK900731", [mod("CLAS:ZCL_SD_CYC_B", 1)], { exportedAt: "2026-12-13T10:00:00Z" }),
      ],
    );
    const together = simulateImports(L, { steps: [["K4DK900730", "K4DK900731"]], systems: ["K4P"] });
    expect(together.systems[0]?.imports.map((i) => [i.transport, i.run, i.rc])).toEqual([
      ["K4DK900730", 0, 0],
      ["K4DK900731", 0, 0],
    ]);
    const apart = simulateImports(L, { order: ["K4DK900730", "K4DK900731"], systems: ["K4P"] });
    expect(apart.systems[0]?.imports.map((i) => [i.transport, i.run, i.rc])).toEqual([
      ["K4DK900730", 0, 8],
      ["K4DK900731", 1, 0],
    ]);
  });

  it("applies what a system already has without reviewing it again", () => {
    // TRiage deployed the method's class to K4P earlier; the report now imports cleanly on top of it.
    const sim = simulateImports(hero(), { order: [T231], systems: ["K4P"], applied: { K4P: [T224] } });
    expect(statusOf(sim, "K4P")).toEqual([[T231, "imported", 0]]);
    expect(sim.order).toEqual([T231]);
    // Its restore point covers the report alone: undoing it leaves the deployed class in place.
    expect(sim.systems[0]?.imports[0]?.restorePoint?.objects).toEqual([
      { key: "PROG:ZR_SD_PRICING", before: 1, after: 2 },
    ]);
    // Applied only where it was deployed: K4Q still lacks the method.
    const q = simulateImports(hero(), { order: [T231], systems: ["K4Q", "K4P"], applied: { K4P: [T224] } });
    expect(statusOf(q, "K4Q")).toEqual([[T231, "imported", 8]]);
    expect(statusOf(q, "K4P")).toEqual([[T231, "imported", 0]]);
  });

  it("runs the same simulation without holding the event loop", async () => {
    const req = { order: [T231, T224], systems: ["K4Q", "K4P"] };
    const order: string[] = [];
    const running = simulateImportsAsync(hero(), req).then((sim) => {
      order.push("simulation");
      return sim;
    });
    await nextTurn();
    order.push("another request");
    expect(await running).toEqual(simulateImports(hero(), req));
    expect(order).toEqual(["another request", "simulation"]);
    // At half duty it rests between reviews, with the same answer.
    expect(await simulateImportsAsync(hero(), req, { duty: 0.5 })).toEqual(simulateImports(hero(), req));
  });

  it("stops at the next review once aborted", async () => {
    const signal = {
      aborted: false,
      throwIfAborted() {
        if (this.aborted) throw new Error("aborted");
      },
    };
    const running = simulateImportsAsync(hero(), { order: [T231, T224] }, { signal });
    signal.aborted = true;
    await expect(running).rejects.toThrow(/abort/i);
  });

  it("needs an order or steps", () => {
    expect(() => simulateImports(hero(), { systems: ["K4P"] })).toThrow(
      "a simulation needs an order or steps",
    );
  });

  it("routes through QAS systems, then PRD systems", () => {
    expect(defaultRoute(hero())).toEqual(["K4Q", "K4P"]);
  });
});

describe("whatIf", () => {
  it("shows what leaving a transport out does", () => {
    const w = whatIf(hero(), { order: [T224, T231], systems: ["K4P"] }, { skip: [T224] });
    expect(w.changes).toEqual([
      {
        system: "K4P",
        transport: T224,
        before: { status: "imported", rc: 0 },
        after: { status: "skipped", rc: null },
      },
      {
        system: "K4P",
        transport: T231,
        before: { status: "imported", rc: 0 },
        after: { status: "imported", rc: 8 },
      },
    ]);
  });

  it("shows what an older target release does: RC 12 imports change nothing", () => {
    const L = heroWith(T224, { sourceComponents: { SAP_BASIS: "758 SP02" } });
    const w = whatIf(
      L,
      { order: [T224, T231], systems: ["K4P"] },
      { components: { K4P: { SAP_BASIS: "757 SP04" } } },
    );
    expect(w.changes).toEqual([
      {
        system: "K4P",
        transport: T224,
        before: { status: "imported", rc: 0 },
        after: { status: "failed", rc: 12 },
      },
      {
        system: "K4P",
        transport: T231,
        before: { status: "imported", rc: 0 },
        after: { status: "imported", rc: 8 },
      },
    ]);
    expect(w.variant.systems[0]?.imports[0]?.blockers.map((b) => b.check)).toEqual(["component_level"]);
    expect(w.variant.systems[0]?.imports[0]?.restorePoint).toBeUndefined();
  });

  it("compares two orders, and a variant order replaces the base's runs", () => {
    const w = whatIf(hero(), { steps: [[T224], [T231]], systems: ["K4P"] }, { order: [T231, T224] });
    expect(w.variant.steps).toEqual([[T231], [T224]]);
    expect(w.changes).toEqual([
      {
        system: "K4P",
        transport: T231,
        before: { status: "imported", rc: 0 },
        after: { status: "imported", rc: 8 },
      },
    ]);
  });

  it("lists nothing when the variant changes nothing", () => {
    expect(whatIf(hero(), { order: [T224, T231], systems: ["K4P"] }, {}).changes).toEqual([]);
  });

  it("lists a system only one of the runs visits", () => {
    const w = whatIf(hero(), { order: [T224], systems: ["K4P"] }, { systems: ["K4Q"] });
    expect(w.changes).toEqual([
      {
        system: "K4P",
        transport: T224,
        before: { status: "imported", rc: 0 },
        after: { status: "absent", rc: null },
      },
      {
        system: "K4Q",
        transport: T224,
        before: { status: "absent", rc: null },
        after: { status: "imported", rc: 0 },
      },
    ]);
  });
});
