import { expect, it } from "vitest";
import { LandscapeIndex } from "../src/model/landscape";
import { compareLandscape, executiveReport } from "../src/planner/analytics";
import { landscape, mod, tr } from "./support/build";

const monday = new Date("2026-12-07T00:00Z");
const at = (h: number) => new Date(+monday + h * 3600000);
const imported = (h: number, rc = 0) => ({ at: at(h).toISOString(), rc });
const event = (ref: string, h: number) => ({
  system: "K4P",
  ref,
  kind: "transport",
  status: "deployed",
  rc: 0,
  deployedAt: at(h),
  rolledBackAt: null,
});
it("recomputes the seven-day seed from raw imports, failed attempts and restores", () => {
  const L = landscape(
    [],
    [
      tr("A", [], { exportedAt: at(-2).toISOString(), imported: { K4P: imported(0, 8), K4Q: imported(-1) } }),
      tr("B", [], {
        author: "J",
        exportedAt: at(-4).toISOString(),
        imported: { K4P: imported(0, 4), K4Q: imported(0) },
      }),
      tr("C", [], { exportedAt: at(50).toISOString(), imported: { K4P: imported(24, 12) } }),
    ],
    { config: { teams: { Finance: ["LENA"], Sales: ["J"] } } },
  );
  const r = executiveReport(
    L,
    [
      event("B", 0),
      event("A", 6),
      { ...event("D", 12), status: "rolled_back", rolledBackAt: at(14) },
      event("E", 168),
    ],
    at(168),
    7,
  );
  // P runs at 0/6/12/24. Leads 2/4/8, failures A,C,D. Recoveries 6/2. Q is separate.
  expect(r.rows.find((s) => s.system === "K4P" && !s.team)).toEqual({
    system: "K4P",
    team: null,
    deployments: 4,
    perWeek: 4,
    changes: 5,
    medianHours: 4,
    failed: 3,
    failureRate: 0.6,
    recovered: 2,
    restoreHours: 4,
  });
  expect(r.total).toEqual({
    changes: 6,
    deployments: 5,
    perWeek: 5,
    medianHours: 4,
    failed: 3,
    failureRate: 0.5,
    recovered: 2,
    restoreHours: 4,
  });
  expect(r.rows.find((s) => s.team === "Finance")).toMatchObject({
    changes: 3,
    deployments: 3,
    medianHours: 2,
    failureRate: 2 / 3,
    restoreHours: 6,
  });
  expect(r.calendar.K4P).toHaveLength(7);
  expect(r.calendar.K4P?.slice(0, 2)).toEqual([
    { date: "2026-12-07", changes: 4, failed: 2 },
    { date: "2026-12-08", changes: 1, failed: 1 },
  ]);
  expect(r.rows.find((s) => s.system === "K4D")).toMatchObject({
    failureRate: null,
    restoreHours: null,
    medianHours: null,
  });
});
it("does not backdate a rollback outside the reporting period", () => {
  expect(
    executiveReport(
      landscape([]),
      [{ ...event("A", 0), status: "rolled_back", rolledBackAt: at(168) }],
      at(168),
      7,
    ).total,
  ).toMatchObject({ failed: 0, restoreHours: null });
});
it("scans both axes without leaking settings or changing shared state", () => {
  const L = landscape([], [tr("A", [mod("PROG:Z", 2)])]);
  L.systems.push({ sid: "NEXT", role: "QAS", client: "200", components: {}, line: "N+1" });
  L.state.K4Q = {
    objects: { "PROG:Z": 2 },
    customizing: [{ direct: true, table: "T", key: "key", values: { a: "secret" } }],
  };
  L.state.NEXT = { objects: { "PROG:Z": 1 }, customizing: [] };
  const idx = new LandscapeIndex(L);
  const baseline = compareLandscape(idx, []);
  expect(baseline).toHaveLength(2);
  expect(baseline).toContainEqual(expect.objectContaining({ axis: "N vs N+1", changed: 1, customizing: 1 }));
  expect(JSON.stringify(baseline)).not.toContain("secret");
  expect(compareLandscape(idx, [event("A", 0)])).toContainEqual(
    expect.objectContaining({ axis: "QAS vs PRD", total: 1, customizing: 1 }),
  );
  expect(compareLandscape(idx, [])).toEqual(baseline);
});
