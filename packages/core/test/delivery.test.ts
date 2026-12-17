import { describe, expect, it } from "vitest";
import {
  deliveryMetrics,
  driftAlerts,
  importStats,
  pendingFor,
  previousOnRoute,
  routes,
} from "../src/planner/delivery";
import { landscape, mod, obj, systems, tr } from "./support/build";

const v = (n: number, transport?: string) => ({
  v: n,
  source: `REPORT z${n}.`,
  ...(transport ? { transport } : {}),
});
const NOW = new Date("2026-12-16T12:00:00Z");

/** Three changes: A in QA and production, B in QA only, C released but nowhere yet. */
function history() {
  const objects = [
    obj("PROG:ZA", [v(1), v(2, "A")]),
    obj("PROG:ZB", [v(1), v(2, "B")]),
    obj("PROG:ZC", [v(1), v(2, "C")]),
  ];
  return landscape(objects, [
    tr("A", [mod("PROG:ZA", 2)], {
      exportedAt: "2026-12-01T08:00:00Z",
      imported: { K4Q: { rc: 0, at: "2026-12-02T08:00:00Z" }, K4P: { rc: 4, at: "2026-12-05T08:00:00Z" } },
    }),
    tr("B", [mod("PROG:ZB", 2)], {
      exportedAt: "2026-12-03T08:00:00Z",
      imported: { K4Q: { rc: 0, at: "2026-12-04T08:00:00Z" } },
    }),
    tr("C", [mod("PROG:ZC", 2)], { exportedAt: "2026-12-10T08:00:00Z" }),
  ]);
}

describe("routes", () => {
  it("run DEV → QAS → PRD per line and leave sandboxes out", () => {
    const L = landscape([], [], {
      systems: [
        ...systems(),
        { sid: "K5P", role: "PRD", client: "300", line: "N+1", components: {} },
        { sid: "K4S", role: "SBX", client: "900", line: "N", components: {} },
        { sid: "K5D", role: "DEV", client: "100", line: "N+1", components: {} },
      ],
    });
    expect(routes(L)).toEqual([
      { line: "N", systems: ["K4D", "K4Q", "K4P"] },
      { line: "N+1", systems: ["K5D", "K5P"] },
    ]);
    expect(previousOnRoute(L, "K4P")).toBe("K4Q");
    expect(previousOnRoute(L, "K4D")).toBeUndefined();
  });
});

describe("pendingFor", () => {
  it("lists released changes not yet in the target, oldest first, and which passed QA", () => {
    expect(pendingFor(history(), "K4P")).toEqual([
      { id: "B", exportedAt: "2026-12-03T08:00:00Z", inPrevious: true },
      { id: "C", exportedAt: "2026-12-10T08:00:00Z", inPrevious: false },
    ]);
    // For QA, the previous system is development, where every released change comes from.
    expect(pendingFor(history(), "K4Q").map((p) => [p.id, p.inPrevious])).toEqual([["C", true]]);
  });
});

describe("driftAlerts", () => {
  it("find nothing when every change followed the route", () => {
    expect(driftAlerts(history())).toEqual([]);
  });

  it("flag a change that skipped QA, and the version it left in production", () => {
    const L = history();
    const c = L.transports.find((t) => t.id === "C");
    if (c) c.imported = { K4P: { rc: 0, at: "2026-12-11T08:00:00Z" } };
    const alerts = driftAlerts(L);
    expect(alerts.map((a) => [a.kind, a.system, a.transport ?? a.object])).toEqual([
      ["skipped_stage", "K4P", "C"],
    ]);
  });

  it("flag customizing changed in production by hand, and a version no transport explains", () => {
    const L = history();
    L.state.K4P = {
      all: 1,
      // ZC's version 2 is in no transport imported here, and QA still has version 1.
      objects: { "PROG:ZC": 2 },
      customizing: [{ table: "T001W", key: "1000", values: { NAME1: "Main" }, direct: true }],
    };
    expect(driftAlerts(L).map((a) => [a.kind, a.object ?? a.detail])).toEqual([
      ["ahead_of_route", "PROG:ZC"],
      ["direct_customizing", "T001W 1000 was changed directly in K4P, not by a transport"],
    ]);
  });
});

describe("deliveryMetrics", () => {
  it("count import runs, lead time from export and failed imports in the window", () => {
    const L = history();
    L.transports.push(
      tr("D", [], {
        exportedAt: "2026-12-04T08:00:00Z",
        imported: { K4P: { rc: 8, at: "2026-12-05T08:00:00Z" } },
      }),
      tr("E", [], {
        exportedAt: "2025-01-01T08:00:00Z",
        imported: { K4P: { rc: 0, at: "2025-02-01T08:00:00Z" } },
      }),
    );
    const m = deliveryMetrics(L, "K4P", NOW, 30);
    expect(m).toMatchObject({
      deployments: 1,
      deploymentDays: 1,
      changes: 2,
      failedImports: 1,
      changeFailureRate: 0.5,
      leadTimeHours: { median: 24, p90: 96 },
    });
    expect(m.perWeek).toBeCloseTo(0.23, 2);
    expect(deliveryMetrics(L, "K4P", NOW, 7)).toMatchObject({
      deployments: 0,
      leadTimeHours: null,
      changeFailureRate: null,
    });
  });

  it("splits the window into weeks that add up to the totals, the last one ending now", () => {
    const L = history();
    L.transports.push(
      tr("D", [], {
        exportedAt: "2026-12-04T08:00:00Z",
        imported: { K4P: { rc: 8, at: "2026-12-05T08:00:00Z" } },
      }),
    );
    const m = deliveryMetrics(L, "K4P", NOW, 30);
    expect(m.weekly).toHaveLength(5);
    expect(m.weekly.reduce((n, w) => n + w.deployments, 0)).toBe(m.deployments);
    expect(m.weekly.reduce((n, w) => n + w.changes, 0)).toBe(m.changes);
    expect(m.weekly.map((w) => w.week)).toEqual([...m.weekly.map((w) => w.week)].sort());
    expect(m.weekly.at(-1)?.week).toBe(new Date(NOW.getTime() - 7 * 86_400_000).toISOString().slice(0, 10));
  });
});

describe("importStats", () => {
  it("count imports and failures per system and keep the latest import", () => {
    expect(importStats(history())).toEqual({
      K4D: { imported: 0, failed: 0 },
      K4Q: { imported: 2, failed: 0, lastImportAt: "2026-12-04T08:00:00Z" },
      K4P: { imported: 1, failed: 0, lastImportAt: "2026-12-05T08:00:00Z" },
    });
  });
});
