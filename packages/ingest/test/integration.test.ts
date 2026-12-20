import {
  artifactOfChange,
  changeOfArtifact,
  isIntegrationChange,
  type Landscape,
  LandscapeIndex,
  pendingFor,
  reviewIntegration,
  runGate,
} from "@triage/core";
import { describe, expect, it } from "vitest";
import { mergeIflowSpec, mergeMeta, prepareIntegration } from "../src/integration";

const MTA = (version: string, extra = "") => `_schema-version: "3.1"
ID: kestrel.pricing
version: ${version}
modules:
  - name: srv
    type: nodejs
    requires:
      - name: db
${extra}resources:
  - name: db
    type: com.sap.xs.hdi-container
    parameters:
      service: hana
      service-plan: hdi-shared
`;

const SCHEMA = `namespace kestrel.pricing;
entity PriceItems {
  key ID   : UUID;
  material : String(40);
  unit     : String(3);
}
`;
const SERVICE = `using { kestrel.pricing as db } from '../db/schema';
service PricingService {
  entity PriceItems as projection on db.PriceItems;
}
`;

const IFLOW = {
  id: "Pricing",
  adapters: [
    {
      id: "MessageFlow_2",
      type: "HTTP",
      direction: "receiver",
      properties: {
        httpAddressWithoutQuery: "https://pricing.kestrel.internal/api",
        httpRequestTimeout: "60000",
      },
    },
  ],
  steps: [{ id: "SubProcess_1", activityType: "ErrorEventSubProcessTemplate" }],
};

function landscape(
  versions: Record<string, Array<Record<string, unknown>>>,
  items: Array<{ key: string; v: number }>,
): Landscape {
  return {
    systems: [
      { sid: "K4Q", role: "QAS", client: "200", line: "N", components: {} },
      { sid: "K4P", role: "PRD", client: "300", line: "N", components: {} },
    ],
    objects: Object.entries(versions).map(([key, vs]) => ({
      key,
      package: "kestrel.pricing",
      versions: vs.map((meta, k) => ({ v: k + 1, meta })),
    })),
    transports: [
      {
        id: "kestrel.pricing-1.5.0",
        kind: "mta",
        description: "",
        author: "MEERA",
        status: "released",
        tasks: [],
        items: items.map((i) => ({ ...i, op: "modify" as const })),
        customizing: [],
        imported: {},
        attributes: {},
      },
    ],
    state: {
      K4Q: { objects: Object.fromEntries(Object.keys(versions).map((k) => [k, 1])), customizing: [] },
      K4P: {
        objects: Object.fromEntries(Object.keys(versions).map((k) => [k, 1])),
        customizing: [],
        integration: { parameters: {}, nonProductionHosts: [] },
      },
    },
    config: {},
  };
}
const review = (l: Landscape) =>
  reviewIntegration(prepareIntegration(l), { change: "kestrel.pricing-1.5.0", target: "K4P" });
const ids = (r: ReturnType<typeof review>) =>
  r.findings.map((f) => `${f.severity} ${f.check}/${f.rule} ${f.ref}`);

describe("spec merges", () => {
  it("merge adapters and steps by id, scripts by path, and drop what a change removes", () => {
    const merged = mergeIflowSpec(IFLOW, {
      version: "2.1.0",
      adapters: [{ id: "MessageFlow_2", properties: { httpRequestTimeout: null, componentVersion: "1.16" } }],
      steps: [
        { id: "SubProcess_1", remove: true },
        { id: "CallActivity_1", activityType: "Enricher" },
      ],
    });
    expect(merged.version).toBe("2.1.0");
    expect((merged.adapters as Array<{ properties: object }>)[0]?.properties).toEqual({
      httpAddressWithoutQuery: "https://pricing.kestrel.internal/api",
      componentVersion: "1.16",
    });
    expect((merged.steps as Array<{ id: string }>).map((s) => s.id)).toEqual(["CallActivity_1"]);
    expect(IFLOW.steps).toHaveLength(1);
  });
  it("merge CDS files and other files by path; anything else replaces", () => {
    const m = mergeMeta(
      { service: "PricingService", cds: { "db/schema.cds": "a", "srv/service.cds": "b" }, mta: "x" },
      { extends: 1, cds: { "db/schema.cds": "a2", "srv/old.cds": null }, mta: "y" },
    );
    expect(m).toEqual({
      service: "PricingService",
      cds: { "db/schema.cds": "a2", "srv/service.cds": "b" },
      mta: "y",
    });
  });
});

describe("prepareIntegration", () => {
  it("parses descriptors and models, resolves extends chains, and leaves its input alone", () => {
    const l = landscape(
      {
        "IFLW:Pricing": [
          { iflow: IFLOW },
          { extends: 1, iflow: { version: "2" } },
          { extends: 2, iflow: { version: "3" } },
        ],
        "MTAR:kestrel.pricing": [{ mta: MTA("1.4.0") }],
      },
      [],
    );
    const before = JSON.stringify(l);
    const p = prepareIntegration(l);
    expect(JSON.stringify(l)).toBe(before);
    const v3 = p.objects[0]?.versions[2]?.meta?.iflow as { version: string; adapters: unknown[] };
    expect(v3.version).toBe("3");
    expect(v3.adapters).toHaveLength(1);
    expect((p.objects[1]?.versions[0]?.meta?.mta as { version: string } | undefined)?.version).toBe("1.4.0");
  });
  it("rejects a version that extends one without meta", () => {
    const l = landscape({ "IFLW:Pricing": [{ extends: 2, iflow: {} }] }, []);
    expect(() => prepareIntegration(l)).toThrow(/extends v2/);
  });
});

describe("the integration review", () => {
  it("passes a clean MTA bump and contract", () => {
    const l = landscape(
      {
        "MTAR:kestrel.pricing": [{ mta: MTA("1.4.0") }, { mta: MTA("1.5.0") }],
        "EDMX:PricingService": [
          { service: "PricingService", cds: { "db/schema.cds": SCHEMA, "srv/s.cds": SERVICE } },
          { extends: 1 },
        ],
      },
      [
        { key: "MTAR:kestrel.pricing", v: 2 },
        { key: "EDMX:PricingService", v: 2 },
      ],
    );
    const r = review(l);
    expect(r).toMatchObject({ decision: "PASS", findings: [], stats: { objectsChecked: 2 } });
  });
  it("blocks a lower MTA version and a removed property, naming the object of each", () => {
    const l = landscape(
      {
        "MTAR:kestrel.pricing": [{ mta: MTA("1.4.0") }, { mta: MTA("1.3.0") }],
        "EDMX:PricingService": [
          { service: "PricingService", cds: { "db/schema.cds": SCHEMA, "srv/s.cds": SERVICE } },
          { extends: 1, cds: { "db/schema.cds": SCHEMA.replace("  unit     : String(3);\n", "") } },
        ],
      },
      [
        { key: "MTAR:kestrel.pricing", v: 2 },
        { key: "EDMX:PricingService", v: 2 },
      ],
    );
    const r = review(l);
    expect(r.decision).toBe("BLOCK");
    expect(ids(r)).toEqual([
      "BLOCK mta_diff/version_lower version",
      "BLOCK odata_contract/property_removed PricingService/PriceItems.unit",
    ]);
    expect(r.findings.map((f) => f.object)).toEqual(["MTAR:kestrel.pricing", "EDMX:PricingService"]);
  });
  it("blocks a removed service, and a new service breaks no one", () => {
    const removed = landscape(
      {
        "EDMX:PricingService": [
          { service: "PricingService", cds: { "db/schema.cds": SCHEMA, "srv/s.cds": SERVICE } },
          { extends: 1, cds: { "srv/s.cds": SERVICE.replace("PricingService", "PriceService") } },
        ],
      },
      [{ key: "EDMX:PricingService", v: 2 }],
    );
    expect(ids(review(removed))).toEqual([
      "BLOCK odata_contract/service_removed PricingService/PricingService",
    ]);
    const fresh = landscape(
      {
        "EDMX:PricingService": [
          { service: "PricingService", cds: { "db/schema.cds": SCHEMA, "srv/s.cds": SERVICE } },
        ],
      },
      [{ key: "EDMX:PricingService", v: 1 }],
    );
    fresh.state.K4P = { objects: {}, customizing: [] };
    expect(review(fresh).findings).toEqual([]);
  });
  it("runs the CPI rules with the target stage's role and values", () => {
    const l = landscape(
      {
        "IFLW:Pricing": [
          { iflow: IFLOW },
          {
            extends: 1,
            iflow: {
              adapters: [
                {
                  id: "MessageFlow_2",
                  properties: { httpAddressWithoutQuery: "https://pricing-qa.kestrel.internal/api" },
                },
              ],
            },
          },
        ],
      },
      [{ key: "IFLW:Pricing", v: 2 }],
    );
    expect(ids(review(l))).toEqual(["BLOCK cpi_rules/non_production_endpoint adapter:MessageFlow_2"]);
    const qa = reviewIntegration(prepareIntegration(l), { change: "kestrel.pricing-1.5.0", target: "K4Q" });
    expect(qa.decision).toBe("PASS");
  });
});

describe("integration changes in the gate and in releases", () => {
  const mta = () =>
    prepareIntegration(
      landscape({ "MTAR:kestrel.pricing": [{ mta: MTA("1.4.0") }, { mta: MTA("1.3.9") }] }, [
        { key: "MTAR:kestrel.pricing", v: 2 },
      ]),
    );

  it("go to the integration review from the gate, which runs the 14 checks only on transports", () => {
    const l = mta();
    const cs = l.transports[0];
    if (!cs) throw new Error("no change");
    expect(isIntegrationChange(cs)).toBe(true);
    expect(
      isIntegrationChange({ kind: "transport", items: [{ key: "EDMX:ZKST_PRICE_SRV", v: 2, op: "modify" }] }),
    ).toBe(true);
    expect(
      isIntegrationChange({
        kind: "transport",
        items: [
          { key: "PROG:ZR_X", v: 2, op: "modify" },
          { key: "EDMX:Y", v: 1, op: "modify" },
        ],
      }),
    ).toBe(false);
    expect(isIntegrationChange({ kind: "transport", items: [] })).toBe(false);
    const req = { change: cs.id, target: "K4P" };
    expect(runGate(l, req)).toEqual({ ...reviewIntegration(l, req), stats: expect.any(Object) });
    expect(runGate(new LandscapeIndex(l), req).findings.map((f) => f.rule)).toContain("version_lower");
    // Only TMS transports wait for an import; a release deploys iFlow packages and MTAs.
    expect(pendingFor(l, "K4P")).toEqual([]);
  });

  it("ship as the release item their model names, and a release item finds its change", () => {
    const l = mta();
    const cs = l.transports[0];
    if (!cs) throw new Error("no change");
    expect(artifactOfChange(l, cs)).toEqual({
      kind: "mta_archive",
      ref: "kestrel.pricing",
      version: "1.3.9",
    });
    expect(artifactOfChange(l, { ...cs, attributes: { mta: "kestrel-pricing", version: "2.0.0" } })).toEqual({
      kind: "mta_archive",
      ref: "kestrel-pricing",
      version: "2.0.0",
    });
    expect(changeOfArtifact(l, { kind: "mta_archive", ref: "kestrel.pricing", version: "1.3.9" })?.id).toBe(
      cs.id,
    );
    expect(
      changeOfArtifact(l, { kind: "mta_archive", ref: "kestrel.pricing", version: "1.4.0" }),
    ).toBeUndefined();
    expect(changeOfArtifact(l, { kind: "cpi_package", ref: "kestrel.pricing" })).toBeUndefined();
    const iflow = prepareIntegration(
      landscape(
        {
          "IFLW:Pricing": [
            { iflow: { ...IFLOW, version: "2.0.3" } },
            { extends: 1, iflow: { version: "2.1.0" } },
          ],
        },
        [{ key: "IFLW:Pricing", v: 2 }],
      ),
    );
    const pkg = {
      ...iflow.transports[0],
      id: "com.kestrel.pricing",
      kind: "iflow",
    } as (typeof iflow.transports)[number];
    expect(artifactOfChange(iflow, pkg)).toEqual({
      kind: "cpi_package",
      ref: "com.kestrel.pricing",
      version: "2.1.0",
    });
    expect(artifactOfChange(iflow, { ...pkg, kind: "transport" })).toBeUndefined();
  });
});
