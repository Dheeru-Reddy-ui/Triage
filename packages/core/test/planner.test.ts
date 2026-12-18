import { describe, expect, it } from "vitest";
import { nextTurn } from "../src/abap/workspace";
import { planImports, planImportsAsync, smallestSafeBundle } from "../src/planner/plan";
import {
  del,
  hero,
  heroObjects,
  heroTransports,
  heroWith,
  landscape,
  mod,
  obj,
  PRICING_V2,
  staticClass,
  T224,
  T231,
  tr,
} from "./support/build";

const NEED = "PROG:ZR_SD_PRICING (line 8) uses ZCL_SD_PRICING->APPLY_CAMPAIGN";
const RULE = "CLAS:ZCL_SD_RULE";

/** A class with versions 1..n, where version 1 is in every system and each later one has a transport. */
function ruleLandscape(carriers: Array<{ id: string; v: number; exportedAt: string; imported?: boolean }>) {
  const versions = [{ v: 1, source: staticClass("ZCL_SD_RULE", ["rate"]) }];
  for (const c of carriers)
    versions.push({
      v: c.v,
      transport: c.id,
      source: staticClass("ZCL_SD_RULE", ["rate", `rate_v${c.v}`]),
    } as never);
  return landscape(
    [obj(RULE, versions)],
    carriers.map((c) =>
      tr(c.id, [mod(RULE, c.v)], {
        exportedAt: c.exportedAt,
        imported: c.imported
          ? { K4Q: { rc: 0, at: "2026-12-14T08:00:00Z" }, K4P: { rc: 0, at: "2026-12-14T09:00:00Z" } }
          : {},
      }),
    ),
  );
}

/** Two new classes whose methods call each other, and a report that calls the first. */
function cycleLandscape() {
  return landscape(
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
      obj("PROG:ZR_SD_CYC", [
        {
          v: 1,
          transport: "K4DK900732",
          source: "REPORT zr_sd_cyc.\n\nSTART-OF-SELECTION.\n  WRITE / zcl_sd_cyc_a=>a_one( ).\n",
        },
      ]),
    ],
    [
      tr("K4DK900730", [mod("CLAS:ZCL_SD_CYC_A", 1)], { exportedAt: "2026-12-13T09:00:00Z" }),
      tr("K4DK900731", [mod("CLAS:ZCL_SD_CYC_B", 1)], { exportedAt: "2026-12-13T10:00:00Z" }),
      tr("K4DK900732", [mod("PROG:ZR_SD_CYC", 1)], { exportedAt: "2026-12-12T09:00:00Z" }),
    ],
  );
}

describe("planImports: dependencies", () => {
  it("moves the transport that ships a method ahead of the one that calls it", () => {
    const plan = planImports(hero(), { target: "K4P", change: T231, bundle: [T231, T224] });
    expect(plan.order).toEqual([T224, T231]);
    expect(plan.steps).toEqual([[T224], [T231]]);
    expect(plan.cycles).toEqual([]);
    expect(plan.edges).toEqual([
      {
        from: T224,
        to: T231,
        reason: "dependency",
        object: "PROG:ZR_SD_PRICING",
        detail: `${NEED}, which ${T224} ships`,
      },
    ]);
    expect(plan.moved).toEqual([
      { transport: T224, ahead: T231, reason: "dependency", object: "PROG:ZR_SD_PRICING" },
    ]);
    expect(plan.added).toEqual([]);
    expect(plan.blockers).toEqual([]);
    expect(plan.decision).toBe("WARN");
    expect(plan.notes).toEqual([`Import ${T224} before ${T231}: ${NEED}, which ${T224} ships.`]);
  });

  it("adds the provider when the change comes alone: the smallest safe bundle", () => {
    const plan = planImports(hero(), { target: "K4P", change: T231 });
    expect(plan.order).toEqual([T224, T231]);
    expect(plan.added).toEqual([
      { transport: T224, requiredBy: T231, object: "PROG:ZR_SD_PRICING", detail: NEED },
    ]);
    expect(plan.moved).toEqual([]);
    expect(plan.decision).toBe("WARN");
    expect(plan.notes).toEqual([`${T224} is added to the bundle: ${NEED}, which it ships.`]);
    expect(smallestSafeBundle(hero(), T231, "K4P")).toEqual([T224, T231]);
  });

  it("passes a bundle already in a safe order", () => {
    const plan = planImports(hero(), { target: "K4P", change: T231, bundle: [T224, T231] });
    expect(plan.order).toEqual([T224, T231]);
    expect(plan.moved).toEqual([]);
    expect(plan.added).toEqual([]);
    expect(plan.decision).toBe("PASS");
    expect(plan.notes).toEqual([]);
  });

  it("adds the change to a bundle that leaves it out", () => {
    const plan = planImports(hero(), { target: "K4P", change: T231, bundle: [T224] });
    expect(plan.order).toEqual([T224, T231]);
    expect(plan.decision).toBe("PASS");
  });

  it("plans the target's queue when given neither a change nor a bundle", () => {
    const plan = planImports(hero(), { target: "K4P" });
    expect(plan.order).toEqual([T224, T231]);
    expect(plan.decision).toBe("PASS");
  });

  it("blocks a provider outside the bundle when it may not add transports", () => {
    const plan = planImports(hero(), { target: "K4P", change: T231, complete: false });
    expect(plan.order).toEqual([T231]);
    expect(plan.blockers).toEqual([
      {
        transport: T231,
        object: "PROG:ZR_SD_PRICING",
        reason: "outside_bundle",
        detail: `${NEED}; it ships with ${T224}, which is not in the bundle`,
        ref: T224,
      },
    ]);
    expect(plan.decision).toBe("BLOCK");
    expect(plan.notes).toEqual([
      `${T231} cannot be imported safely: ${NEED}; it ships with ${T224}, which is not in the bundle.`,
    ]);
  });

  it("blocks when the provider is not released, and does not add it", () => {
    const L = heroWith(T224, {
      status: "modifiable",
      tasks: [{ id: `${T224}T`, owner: "LENA", status: "modifiable" }],
    });
    const plan = planImports(L, { target: "K4P", change: T231 });
    expect(plan.order).toEqual([T231]);
    expect(plan.added).toEqual([]);
    expect(plan.blockers).toEqual([
      {
        transport: T231,
        object: "PROG:ZR_SD_PRICING",
        reason: "unreleased_dependency",
        detail: `${NEED}; it ships with ${T224}, which is not released`,
        ref: T224,
      },
    ]);
    expect(plan.decision).toBe("BLOCK");
  });

  it("blocks when no transport ships what the change needs", () => {
    const L = landscape(
      heroObjects(),
      heroTransports().filter((t) => t.id !== T224),
    );
    const plan = planImports(L, { target: "K4P", change: T231 });
    expect(plan.blockers).toEqual([
      {
        transport: T231,
        object: "PROG:ZR_SD_PRICING",
        reason: "missing_dependency",
        detail: `${NEED}; no transport that is not yet imported ships it`,
        ref: undefined,
      },
    ]);
    expect(plan.decision).toBe("BLOCK");
  });

  it("needs nothing that the target already has, and leaves imported transports out", () => {
    const L = heroWith(T224, { imported: { K4Q: { rc: 0, at: "2026-12-13T08:00:00Z" } } });
    const qas = planImports(L, { target: "K4Q", change: T231 });
    expect(qas.order).toEqual([T231]);
    expect(qas.decision).toBe("PASS");
    const prd = planImports(L, { target: "K4P", change: T231 });
    expect(prd.order).toEqual([T224, T231]);
    expect(prd.decision).toBe("WARN");
    const listed = planImports(L, { target: "K4Q", change: T231, bundle: [T224, T231] });
    expect(listed.order).toEqual([T231]);
    expect(listed.alreadyImported).toEqual([T224]);
    expect(listed.decision).toBe("PASS");
    expect(listed.notes).toEqual([`${T224} is already imported into K4Q and is left out.`]);
  });

  it("prefers a provider in the bundle to an older one outside it", () => {
    const L = hero();
    L.objects[0]?.versions.push({
      v: 3,
      transport: "K4DK900770",
      source: PRICING_V2.replace("iv_price DIV 20", "iv_price DIV 25"),
    });
    L.transports.push(
      tr("K4DK900770", [mod("CLAS:ZCL_SD_PRICING", 3)], { exportedAt: "2026-12-13T16:00:00Z" }),
    );
    const plan = planImports(L, { target: "K4P", change: T231, bundle: ["K4DK900770", T231] });
    expect(plan.order).toEqual(["K4DK900770", T231]);
    expect(plan.added).toEqual([]);
    expect(plan.decision).toBe("PASS");
  });

  it("follows a dependency on a new table column through a class to a report", () => {
    const cond = heroObjects().find((o) => o.key === "TABL:ZSD_PRICE_COND");
    const v1 = cond?.versions[0]?.ddic;
    if (v1?.kind !== "table") throw new Error("fixture");
    const L = landscape(
      [
        ...heroObjects().filter((o) => o.key !== "TABL:ZSD_PRICE_COND"),
        obj("TABL:ZSD_PRICE_COND", [
          { v: 1, ddic: v1 },
          {
            v: 2,
            transport: "K4DK900740",
            ddic: { ...v1, fields: [...v1.fields, { name: "CAMPAIGN_ID", type: "CHAR", length: 10 }] },
          },
        ]),
        obj("CLAS:ZCL_SD_CAMP", [
          {
            v: 1,
            transport: "K4DK900741",
            source: `CLASS zcl_sd_camp DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    CLASS-METHODS campaign_of
      IMPORTING iv_kunnr           TYPE string
      RETURNING VALUE(rv_campaign) TYPE string.
ENDCLASS.

CLASS zcl_sd_camp IMPLEMENTATION.
  METHOD campaign_of.
    SELECT SINGLE campaign_id FROM zsd_price_cond
      WHERE kunnr = @iv_kunnr
      INTO @rv_campaign.
  ENDMETHOD.
ENDCLASS.
`,
          },
        ]),
        obj("PROG:ZR_SD_CAMP", [
          {
            v: 1,
            transport: "K4DK900742",
            source:
              "REPORT zr_sd_camp.\n\nSTART-OF-SELECTION.\n  WRITE / zcl_sd_camp=>campaign_of( '0000100001' ).\n",
          },
        ]),
      ],
      [
        ...heroTransports(),
        tr("K4DK900740", [mod("TABL:ZSD_PRICE_COND", 2)], { exportedAt: "2026-12-12T09:00:00Z" }),
        tr("K4DK900741", [mod("CLAS:ZCL_SD_CAMP", 1)], { exportedAt: "2026-12-12T11:00:00Z" }),
        tr("K4DK900742", [mod("PROG:ZR_SD_CAMP", 1)], { exportedAt: "2026-12-11T15:00:00Z" }),
      ],
    );
    const plan = planImports(L, { target: "K4P", change: "K4DK900742" });
    expect(plan.order).toEqual(["K4DK900740", "K4DK900741", "K4DK900742"]);
    expect(plan.added.map((a) => [a.transport, a.requiredBy])).toEqual([
      ["K4DK900741", "K4DK900742"],
      ["K4DK900740", "K4DK900741"],
    ]);
    expect(plan.edges.find((e) => e.from === "K4DK900740")?.detail).toBe(
      "CLAS:ZCL_SD_CAMP (line 10) uses ZSD_PRICE_COND->CAMPAIGN_ID, which K4DK900740 ships",
    );
    // The unrelated hero transports in the queue are not added.
    expect(plan.order).not.toContain(T224);
  });
});

describe("planImportsAsync", () => {
  it("plans the same without holding the event loop", async () => {
    const req = { target: "K4P", change: T231 };
    const order: string[] = [];
    const running = planImportsAsync(hero(), req).then((plan) => {
      order.push("plan");
      return plan;
    });
    await nextTurn();
    order.push("another request");
    expect(await running).toEqual(planImports(hero(), req));
    expect(order).toEqual(["another request", "plan"]);
  });
});

describe("planImports: versions, deletions and downgrades", () => {
  it("orders carriers of one object by version, whatever the proposed order", () => {
    const L = ruleLandscape([
      { id: "K4DK900710", v: 2, exportedAt: "2026-12-10T09:00:00Z" },
      { id: "K4DK900711", v: 3, exportedAt: "2026-12-11T09:00:00Z" },
      { id: "K4DK900712", v: 4, exportedAt: "2026-12-12T09:00:00Z" },
    ]);
    const plan = planImports(L, { target: "K4P", bundle: ["K4DK900712", "K4DK900711", "K4DK900710"] });
    expect(plan.order).toEqual(["K4DK900710", "K4DK900711", "K4DK900712"]);
    expect(plan.edges).toEqual([
      {
        from: "K4DK900710",
        to: "K4DK900711",
        reason: "version",
        object: RULE,
        detail: `K4DK900710 carries version 2 of ${RULE}, K4DK900711 version 3`,
      },
      {
        from: "K4DK900711",
        to: "K4DK900712",
        reason: "version",
        object: RULE,
        detail: `K4DK900711 carries version 3 of ${RULE}, K4DK900712 version 4`,
      },
    ]);
    expect(plan.moved.map((m) => [m.transport, m.ahead, m.reason])).toEqual([
      ["K4DK900710", "K4DK900711", "version"],
      ["K4DK900711", "K4DK900712", "version"],
    ]);
    expect(plan.decision).toBe("WARN");
  });

  it("goes by version, not export time, for two modifications", () => {
    const L = ruleLandscape([
      { id: "K4DK900711", v: 3, exportedAt: "2026-12-10T09:00:00Z" },
      { id: "K4DK900710", v: 2, exportedAt: "2026-12-11T09:00:00Z" },
    ]);
    expect(planImports(L, { target: "K4P", bundle: ["K4DK900711", "K4DK900710"] }).order).toEqual([
      "K4DK900710",
      "K4DK900711",
    ]);
  });

  it("puts a deletion after the modification exported before it", () => {
    const L = ruleLandscape([{ id: "K4DK900780", v: 2, exportedAt: "2026-12-13T09:00:00Z" }]);
    L.transports.push(tr("K4DK900781", [del(RULE)], { exportedAt: "2026-12-14T09:00:00Z" }));
    const plan = planImports(L, { target: "K4P", bundle: ["K4DK900781", "K4DK900780"] });
    expect(plan.order).toEqual(["K4DK900780", "K4DK900781"]);
    expect(plan.edges[0]?.detail).toBe(`K4DK900780 carries version 2 of ${RULE}, K4DK900781 its deletion`);
    expect(plan.decision).toBe("WARN");
  });

  it("blocks a transport that would bring back an older version", () => {
    const L = ruleLandscape([
      { id: "K4DK900760", v: 2, exportedAt: "2026-12-01T09:00:00Z" },
      { id: "K4DK900761", v: 3, exportedAt: "2026-12-05T09:00:00Z", imported: true },
    ]);
    const plan = planImports(L, { target: "K4P", change: "K4DK900760" });
    expect(plan.order).toEqual(["K4DK900760"]);
    expect(plan.blockers).toEqual([
      {
        transport: "K4DK900760",
        object: RULE,
        reason: "downgrade",
        detail: `K4DK900760 carries ${RULE} version 2, older than version 3 in K4P`,
        ref: "K4DK900760",
      },
    ]);
    expect(plan.decision).toBe("BLOCK");
  });
});

describe("planImports: cycles", () => {
  it("imports transports that need each other in one run", () => {
    const plan = planImports(cycleLandscape(), { target: "K4P", bundle: ["K4DK900731", "K4DK900730"] });
    expect(plan.steps).toEqual([["K4DK900730", "K4DK900731"]]);
    expect(plan.cycles).toEqual([["K4DK900730", "K4DK900731"]]);
    expect(plan.edges.map((e) => [e.from, e.to])).toEqual([
      ["K4DK900730", "K4DK900731"],
      ["K4DK900731", "K4DK900730"],
    ]);
    // Inside a cycle nothing goes first, so nothing is moved.
    expect(plan.moved).toEqual([]);
    expect(plan.decision).toBe("WARN");
    expect(plan.notes).toEqual(["K4DK900730, K4DK900731 depend on each other: import them in one run."]);
  });

  it("puts what depends on a cycle after it", () => {
    const plan = planImports(cycleLandscape(), { target: "K4P", change: "K4DK900732" });
    expect(plan.steps).toEqual([["K4DK900730", "K4DK900731"], ["K4DK900732"]]);
    expect(plan.order).toEqual(["K4DK900730", "K4DK900731", "K4DK900732"]);
    expect(plan.added.map((a) => a.transport)).toEqual(["K4DK900730", "K4DK900731"]);
  });
});

describe("planImports: determinism and input errors", () => {
  it("gives the same plan for any listing of the same bundle", () => {
    const L = cycleLandscape();
    L.objects.push(...heroObjects());
    L.transports.push(...heroTransports());
    const ids = ["K4DK900732", T231, "K4DK900730", T224, "K4DK900731"];
    const base = planImports(L, { target: "K4P", bundle: ids });
    for (const bundle of [[...ids].reverse(), [ids[2], ids[0], ids[4], ids[1], ids[3]] as string[]]) {
      const p = planImports(L, { target: "K4P", bundle });
      expect({
        order: p.order,
        steps: p.steps,
        edges: p.edges,
        added: p.added,
        blockers: p.blockers,
      }).toEqual({
        order: base.order,
        steps: base.steps,
        edges: base.edges,
        added: base.added,
        blockers: base.blockers,
      });
    }
    expect(planImports(L, { target: "K4P", bundle: ids })).toEqual(base);
  });

  it("rejects unknown transports and systems", () => {
    expect(() => planImports(hero(), { target: "K4P", change: "K4DK999999" })).toThrow(
      "unknown transport K4DK999999",
    );
    expect(() => planImports(hero(), { target: "K4X", change: T231 })).toThrow("unknown system K4X");
  });
});
