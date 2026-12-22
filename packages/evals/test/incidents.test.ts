import { type DeploymentEvidence, LandscapeIndex, rankCauses } from "@triage/core";
import { describe, expect, it } from "vitest";
import { demoLandscape } from "../src/demo";

// Each incident has five overlapping transports, plus a future import and a stale one.
// Expected transport and line are labels, independent of ranking order.
const cases: Array<[string, string, number | null, string, number]> = [
  ["ZR_PRICE", "COMPUTE_BCD_OVERFLOW", 2, "A", 2],
  ["ZR_INVOICE", "CONVT_NO_NUMBER", 4, "B", 4],
  ["ZR_CREDIT", "DBSQL_DUPLICATE_KEY_ERROR", 6, "C", 6],
  ["ZR_DELIVERY", "MESSAGE_TYPE_X", 4, "B", 4],
  ["ZR_BILL", "OBJECTS_OBJREF_NOT_ASSIGNED", 2, "A", 2],
  ["ZR_RATES", "BCD_ZERODIVIDE", 6, "C", 6],
  ["ZR_PAYMENT", "DBSQL_SQL_ERROR", 2, "A", 2],
  ["ZR_VENDOR", "GETWA_NOT_ASSIGNED", 4, "B", 4],
  ["ZR_RECON", "TIME_OUT", 6, "C", 6],
  ["ZR_ORDERS", "CONVT_OVERFLOW", 4, "B", 4],
  ["ZR_STOCK", "CX_SY_ITAB_LINE_NOT_FOUND", 2, "A", 2],
  ["ZR_SHIP", "TSV_TNEW_PAGE_ALLOC_FAILED", 6, "C", 6],
  ["ZR_MRP", "CALL_FUNCTION_CONFLICT_TYPE", 2, "A", 2],
  ["ZR_IMPORT", "SYNTAX_ERROR", 6, "C", 6],
  ["ZR_PAYROLL", "ASSERTION_FAILED", 11, "D", 11],
  ["ZR_PERIOD", "LOAD_PROGRAM_NOT_FOUND", 13, "E", 13],
  ["ZR_TRANSFER", "RFC_FAILURE", 11, "D", 11],
  ["ZR_MASTER", "SQL_CAUGHT_RABAX", 6, "C", 6],
  ["ZR_VENDOR_SYNC", "SHORTDUMP", 1, "A", 2],
  ["ZR_QUERY", "DBSQL_SQL_ERROR", 8, "C", 6],
  ["ZR_EWM", "SYSTEM_FAILURE", 3, "A", 2],
  ["ZR_PROCESS", "MESSAGE_TYPE_X", 5, "B", 4],
  ["ZR_IDOC", "PERFORM_NOT_FOUND", 7, "C", 6],
  ["ZR_ARCHIVE", "CONVT_OVERFLOW", 14, "E", 13],
  ["ZR_AUTH", "AUTH_FAILED", null, "A", 2],
  ["ZR_LOCK", "ENQUEUE_FAIL", null, "A", 2],
  ["ZR_BATCH", "JOB_CANCELLED", null, "E", 13],
  ["ZR_SHIFT", "SYSTEM_FAILURE", null, "A", 2],
  ["ZR_MONITOR", "LOGON_FAILED", null, "A", 2],
  ["ZR_JOB", "UPDATE_TERMINATED", null, "B", 4],
];
const base = demoLandscape();
const pricing = base.transports.find((t) => t.id === "K4DK900231");
if (!pricing) throw new Error("Missing template");
const template = pricing;
const epoch = Date.parse("2026-12-20T10:00:00Z");
function timeline(program: string): DeploymentEvidence[] {
  const minutes =
    program === "ZR_BATCH"
      ? [100, -10, 90, 1600, 30, 15, 3]
      : program === "ZR_JOB"
        ? [15, -10, 25, 1600, 2, 160, 48]
        : [55, -10, 5, 1600, 25, 210, 130];
  return ["C", "FUTURE", "A", "OLD", "B", "D", "E"].map((ref, i) => ({
    id: ref,
    ref,
    releaseId: ref,
    at: new Date(epoch - (minutes[i] ?? 0) * 60000).toISOString(),
  }));
}
function run([program, code, line]: (typeof cases)[number]) {
  const events = timeline(program);
  const key = "PROG:" + program;
  const original = [
    "REPORT " + program + ".",
    "DATA x TYPE i.",
    "START-OF-SELECTION.",
    "x = 1.",
    "WRITE x.",
    "WRITE / x.",
    "IF x > 0.",
    "x = x + 1.",
    "ENDIF.",
    "DO 2 TIMES.",
    "x = x * 2.",
    "ENDDO.",
    "WRITE / sy-subrc.",
  ];
  const versions = [
    { v: 1, source: original.join("\n") },
    ...events.map((e, i) => ({
      v: i + 2,
      source: original
        .map((s, k) => (k === ({ A: 1, B: 3, C: 5, D: 10, E: 12 }[e.ref] ?? 1) ? s + " WRITE 'changed'." : s))
        .join("\n"),
    })),
  ];
  const idx = new LandscapeIndex({
    ...base,
    objects: [{ key, package: "Z", versions }],
    transports: events.map((e, i) => ({ ...template, id: e.ref, items: [{ key, v: i + 2, op: "modify" }] })),
    state: { K4P: { objects: { [key]: 1 }, customizing: [] } },
  });
  return rankCauses(idx, "K4P", events, { program, code, line, at: new Date(epoch).toISOString() });
}
describe("P14 incident goldens", () => {
  it.each(cases)("%s %s", (program, code, line, ref, expected) => {
    const ranked = run([program, code, line, ref, expected]);
    expect(ranked[0]).toMatchObject({ object: "PROG:" + program, ref, line: expected });
    expect(ranked.map((c) => c.ref).sort()).toEqual(["A", "B", "C", "D", "E"]);
  });
  it("meets both top-k release thresholds", () => {
    expect(cases).toHaveLength(30);
    for (const [k, min] of [
      [1, 0.95],
      [3, 0.99],
    ] as const) {
      const hits = cases.filter((c) =>
        run(c)
          .slice(0, k)
          .some((r) => r.ref === c[3] && r.line === c[4]),
      ).length;
      expect(hits / cases.length).toBeGreaterThanOrEqual(min);
    }
  });
});
