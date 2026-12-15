import { describe, expect, it } from "vitest";
import { parseCheck } from "../src/abap/parse-check";
import { checkHeldout, makeBundle, readBundle } from "../src/heldout/bundle";
import { deriveActiveVersions, loadText, reviewedVersion, ScenarioError } from "../src/scenario/load";

const FIXTURE = `
kind: fixture
id: base
landscape:
  systems:
    - { sid: T1D, role: DEV }
    - { sid: T1Q, role: QAS }
    - { sid: T1P, role: PRD }
  state:
    T1D: { all: 1 }
    T1Q: { all: 1 }
    T1P: { all: 1 }
  objects:
    - key: CLAS:ZCL_A
      package: ZPKG
      versions:
        - v: 1
          source: |
            CLASS zcl_a DEFINITION PUBLIC.
              PUBLIC SECTION.
                METHODS run.
            ENDCLASS.
            CLASS zcl_a IMPLEMENTATION.
              METHOD run.
                RETURN.
              ENDMETHOD.
            ENDCLASS.
    - key: PROG:ZREP
      package: ZPKG
      versions:
        - v: 1
          source: |
            REPORT zrep.
            DATA lo TYPE REF TO zcl_a.
            CREATE OBJECT lo.
            lo->run( ).
`;

const scenario = (body: string) => `${FIXTURE}\n---\n${body}`;

describe("loader", () => {
  it("merges an extending scenario into its fixture and keeps the base package", () => {
    const { scenarios } = loadText(
      scenario(`
id: T-001
title: change A
extends: base
landscape:
  objects:
    - key: CLAS:ZCL_A
      versions:
        - { v: 2, transport: T1DK900001, source: "CLASS zcl_a DEFINITION PUBLIC.\\nENDCLASS." }
  transports:
    - { id: T1DK900001, author: ANNA, ticket: CHG-1, description: Change class A, items: [{ key: CLAS:ZCL_A, v: 2 }] }
review: { change: T1DK900001, target: T1P }
expected: { decision: PASS }
`),
    );
    const s = scenarios[0]!;
    const a = s.landscape.objects.find((o) => o.key === "CLAS:ZCL_A")!;
    expect(a.package).toBe("ZPKG");
    expect(a.versions.map((v) => v.v)).toEqual([1, 2]);
    expect(s.activeVersions.T1P).toEqual({ "CLAS:ZCL_A": 1, "PROG:ZREP": 1 });
    expect(reviewedVersion(s, "CLAS:ZCL_A")).toBe(2);
    expect(reviewedVersion(s, "PROG:ZREP")).toBe(1);
  });

  it("derives active versions from baseline, ordered imports, deletions and overrides", () => {
    const { scenarios } = loadText(
      scenario(`
id: T-002
title: imports
extends: base
landscape:
  objects:
    - key: CLAS:ZCL_A
      versions:
        - { v: 2, transport: T1DK900002 }
        - { v: 3, transport: T1DK900003 }
    - key: CLAS:ZCL_NEW
      versions:
        - { v: 1, transport: T1DK900004 }
  transports:
    - { id: T1DK900003, author: A, exportedAt: "2026-01-03", imported: { T1Q: { rc: 0, at: "2026-01-05" } }, items: [{ key: CLAS:ZCL_A, v: 3 }] }
    - { id: T1DK900002, author: A, exportedAt: "2026-01-02", imported: { T1Q: { rc: 0, at: "2026-01-06" } }, items: [{ key: CLAS:ZCL_A, v: 2 }] }
    - { id: T1DK900004, author: A, items: [{ key: CLAS:ZCL_NEW, v: 1 }] }
    - { id: T1DK900005, author: A, imported: { T1P: { rc: 4 } }, items: [{ key: PROG:ZREP, op: delete }] }
  state:
    T1D: { objects: { CLAS:ZCL_A: 3, CLAS:ZCL_NEW: 1 } }
review: { change: T1DK900004, target: T1P }
expected: { decision: PASS }
`),
    );
    const s = scenarios[0]!;
    // T1Q: v3 imported first (Jan 5), then v2 on Jan 6 overwrites it, as a real import would.
    expect(s.activeVersions.T1Q?.["CLAS:ZCL_A"]).toBe(2);
    // a version born in a transport is not active anywhere until imported or set explicitly
    expect(s.activeVersions.T1Q?.["CLAS:ZCL_NEW"]).toBeUndefined();
    expect(s.activeVersions.T1D).toMatchObject({ "CLAS:ZCL_A": 3, "CLAS:ZCL_NEW": 1 });
    // deletion removes the object from the target
    expect(s.activeVersions.T1P).toEqual({ "CLAS:ZCL_A": 1 });
    expect(deriveActiveVersions(s.landscape)).toEqual(s.activeVersions);
  });

  it("resolves lineContains to a line and rejects ambiguous or missing text", () => {
    const base = (text: string) =>
      scenario(`
id: T-003
title: lines
extends: base
landscape:
  transports:
    - { id: T1DK900006, author: A, items: [{ key: PROG:ZREP, v: 1 }] }
review: { change: T1DK900006, target: T1P }
expected:
  decision: BLOCK
  findings:
    - { check: syntax_target, object: PROG:ZREP, lineContains: "${text}" }
`);
    const { scenarios } = loadText(base("lo->run( )"));
    expect(scenarios[0]!.expected.findings[0]!.line).toBe(4);
    expect(() => loadText(base("lo"))).toThrow(/ambiguous/);
    expect(() => loadText(base("nowhere"))).toThrow(/not found/);
  });

  it("rejects broken references", () => {
    const bad = (transports: string, review = "{ change: T1DK900007, target: T1P }") =>
      scenario(`
id: T-004
title: integrity
extends: base
landscape:
  transports: ${transports}
review: ${review}
expected: { decision: PASS }
`);
    expect(() =>
      loadText(bad("[{ id: T1DK900007, author: A, items: [{ key: CLAS:ZCL_GONE, v: 1 }] }]")),
    ).toThrow(/unknown object/);
    expect(() =>
      loadText(bad("[{ id: T1DK900007, author: A, items: [{ key: CLAS:ZCL_A, v: 9 }] }]")),
    ).toThrow(/has no v9/);
    expect(() =>
      loadText(bad("[{ id: T1DK900007, author: A }]", "{ change: T1DK900099, target: T1P }")),
    ).toThrow(/is not a transport/);
    expect(() =>
      loadText(bad("[{ id: T1DK900007, author: A }]", "{ change: T1DK900007, target: X9X }")),
    ).toThrow(/is not a system/);
    expect(() =>
      loadText(`id: T-005\ntitle: x\nreview: { change: a, target: b }\nexpected: { decision: MAYBE }`),
    ).toThrow(ScenarioError);
  });
});

describe("held-out rules", () => {
  const doc = (id: string, decision: string, cls: string, findings = "[]", forbid = "[]") => `
id: ${id}
title: case ${id}
origin: heldout
class: ${cls}
extends: base
landscape:
  transports:
    - { id: T1DK9${id.slice(2)}01, author: A, ticket: CHG-1, description: A long enough text, items: [{ key: PROG:ZREP, v: 1 }] }
review: { change: T1DK9${id.slice(2)}01, target: T1P }
expected: { decision: ${decision}, findings: ${findings}, forbid: ${forbid} }
`;

  it("accepts a consistent set", () => {
    const { scenarios } = loadText(
      [
        FIXTURE,
        doc("H-001", "BLOCK", "downgrade", "[{ check: downgrade }]"),
        doc("H-002", "PASS", "clean"),
      ].join("\n---\n"),
    );
    expect(checkHeldout(scenarios, 2)).toEqual({ errors: [], warnings: [] });
  });

  it("flags gaps, wrong findings and module checks", () => {
    const { scenarios } = loadText(
      [
        FIXTURE,
        doc("H-001", "PASS", "clean", "[{ check: downgrade }]"),
        doc("H-003", "WARN", "sequence", "[{ check: sequence, severity: BLOCK }]"),
        doc("H-004", "BLOCK", "downgrade", "[{ check: clean_core }]"),
      ].join("\n---\n"),
    );
    const { errors } = checkHeldout(scenarios, 4);
    expect(errors.join("\n")).toMatch(/expected 4 scenarios, found 3/);
    expect(errors.join("\n")).toMatch(/without gaps/);
    expect(errors.join("\n")).toMatch(/PASS case lists required findings/);
    expect(errors.join("\n")).toMatch(/WARN case requires a BLOCK finding/);
    expect(errors.join("\n")).toMatch(/clean_core is not a policy-v1 gate check/);
  });
});

describe("bundle", () => {
  it("round-trips and detects tampering", () => {
    const { bundle, bytes } = makeBundle([
      { name: "b.yaml", content: "b" },
      { name: "a.yaml", content: "a" },
    ]);
    expect(bundle.files.map((f) => f.name)).toEqual(["a.yaml", "b.yaml"]);
    expect(readBundle(bytes).files[1]!.content).toBe("b");
    const tampered = new TextEncoder().encode(
      new TextDecoder().decode(bytes).replace('"content":"b"', '"content":"x"'),
    );
    expect(() => readBundle(tampered)).toThrow(/fails its hash/);
  });
});

describe("ABAP parse check", () => {
  it("reports unparsable statements and broken structure, and passes clean code", () => {
    const problems = parseCheck([
      { label: "period", key: "PROG:ZT1", source: "REPORT zt1.\nDATA lv TYPE i\nWRITE lv.\n" },
      { label: "structure", key: "PROG:ZT2", source: "REPORT zt2.\nIF 1 = 1.\n  WRITE 'x'.\n" },
      { label: "fine", key: "PROG:ZT3", source: "REPORT zt3.\nDATA lv TYPE i.\nWRITE lv.\n" },
    ]);
    expect(problems.map((p) => p.label).sort()).toEqual(["period", "structure"]);
  });
});
