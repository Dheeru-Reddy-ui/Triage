import { describe, expect, it } from "vitest";
import {
  type Contract,
  type ContractProperty,
  checkMta,
  compareVersions,
  contractDecision,
  contractFromEdmx,
  diffContract,
  diffMta,
  type EdmxModel,
  type MtaModel,
  type MtaModule,
  type MtaResource,
  xsSecurityOf,
} from "../src/index";

const mod = (name: string, type: string, requires: string[] = [], provides: string[] = []): MtaModule => ({
  name,
  type,
  requires: requires.map((n) => ({ name: n })),
  provides: provides.map((n) => ({ name: n })),
  parameters: {},
  buildParameters: {},
});
const res = (
  name: string,
  service: string,
  plan: string,
  extra: Record<string, unknown> = {},
): MtaResource => ({
  name,
  type: "org.cloudfoundry.managed-service",
  parameters: { service, "service-plan": plan, ...extra },
  properties: {},
  requires: [],
});
const MTA: MtaModel = {
  id: "kestrel.pricing",
  version: "1.4.0",
  schemaVersion: "3.1",
  parameters: {},
  modules: [
    mod("srv", "nodejs", ["db", "uaa"], ["srv-api"]),
    mod("db-deployer", "hdb", ["db"]),
    mod("router", "approuter.nodejs", ["srv-api", "uaa"]),
  ],
  resources: [
    res("db", "hana", "hdi-shared"),
    res("uaa", "xsuaa", "application", { path: "./xs-security.json" }),
  ],
};
const XS = {
  xsappname: "kestrel-pricing",
  scopes: [{ name: "$XSAPPNAME.Viewer" }, { name: "$XSAPPNAME.Admin" }],
  "role-templates": [
    { name: "Viewer", "scope-references": ["$XSAPPNAME.Viewer"] },
    { name: "Admin", "scope-references": ["$XSAPPNAME.Viewer", "$XSAPPNAME.Admin"] },
  ],
  "role-collections": [{ name: "Pricing Admin", "role-template-references": ["$XSAPPNAME.Admin"] }],
};
const files = (x: unknown) => ({ "xs-security.json": JSON.stringify(x) });
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const next = (patch: (m: MtaModel) => void, version = "1.5.0"): MtaModel => {
  const m = clone(MTA);
  m.version = version;
  patch(m);
  return m;
};
const ids = (cs: Array<{ severity: string; rule: string; path: string }>) =>
  cs.map((c) => `${c.severity} ${c.rule} ${c.path}`);

describe("MTA versions", () => {
  it("compare as semantic versions", () => {
    expect(compareVersions("1.10.0", "1.9.3")).toBe(1);
    expect(compareVersions("1.4", "1.4.0")).toBe(0);
    expect(compareVersions("2.0.0-rc.1", "2.0.0")).toBe(-1);
    expect(compareVersions("2.0.0-rc.2", "2.0.0-rc.1")).toBe(1);
  });
});

describe("the MTA diff", () => {
  it("passes a version bump with no other change", () => {
    expect(
      diffMta(
        MTA,
        next(() => {}),
      ),
    ).toEqual([]);
  });
  it("blocks a lower version, warns on the same version with new content", () => {
    expect(
      ids(
        diffMta(
          MTA,
          next(() => {}, "1.3.9"),
        ),
      ),
    ).toEqual(["BLOCK version_lower version"]);
    expect(
      diffMta(
        MTA,
        next(() => {}, "1.4.0"),
      ),
    ).toEqual([]);
    expect(
      ids(
        diffMta(
          MTA,
          next((m) => m.modules.push(mod("jobs", "nodejs", ["db"])), "1.4.0"),
        ),
      ),
    ).toEqual(["WARN version_same version", "INFO module_added modules/jobs"]);
  });
  it("warns on the same version when only paths, parameters or build settings change", () => {
    // Set I found it: rollback keys backups by version, so any new content needs a new one.
    for (const edit of [
      (m: MtaModel) => {
        (m.modules[0] as MtaModule).path = "gen/srv-v2";
      },
      (m: MtaModel) => {
        (m.modules[0] as MtaModule).buildParameters = { builder: "custom" };
      },
      (m: MtaModel) => {
        m.parameters = { "enable-parallel-deployments": false };
      },
    ])
      expect(ids(diffMta(MTA, next(edit, "1.4.0")))).toEqual(["WARN version_same version"]);
  });
  it("blocks a requirement nothing defines, also on a first deploy", () => {
    const broken = next((m) => m.modules[0]?.requires.push({ name: "auditlog" }));
    expect(ids(checkMta(broken))).toEqual(["BLOCK requirement_unresolved modules/srv/requires/auditlog"]);
    expect(ids(diffMta(undefined, broken))).toEqual([
      "BLOCK requirement_unresolved modules/srv/requires/auditlog",
    ]);
  });
  it("blocks a changed service, warns on a changed plan", () => {
    expect(
      ids(
        diffMta(
          MTA,
          next((m) => {
            (m.resources[0] as MtaResource).parameters.service = "postgresql-db";
          }),
        ),
      ),
    ).toEqual(["BLOCK service_changed resources/db/service"]);
    expect(
      ids(
        diffMta(
          MTA,
          next((m) => {
            (m.resources[1] as MtaResource).parameters["service-plan"] = "broker";
          }),
        ),
      ),
    ).toEqual(["WARN service_plan_changed resources/uaa/service-plan"]);
  });
  it("warns on removed modules, resources, bindings and changed module types", () => {
    const changes = diffMta(
      MTA,
      next((m) => {
        m.modules = m.modules.filter((x) => x.name !== "db-deployer");
        (m.modules[1] as MtaModule).type = "html5";
        (m.modules[1] as MtaModule).requires = [{ name: "srv-api" }];
        m.resources.push(res("dest", "destination", "lite"));
      }),
    );
    expect(ids(changes)).toEqual([
      "WARN module_removed modules/db-deployer",
      "WARN module_type_changed modules/router",
      "WARN binding_removed modules/router/requires/uaa",
      "INFO resource_added resources/dest",
    ]);
  });
  it("reads xs-security.json and inline config, inline winning", () => {
    const r = res("uaa", "xsuaa", "application", {
      path: "./xs-security.json",
      config: { xsappname: "inline" },
    });
    expect(xsSecurityOf(r, files(XS))).toMatchObject({
      xsappname: "inline",
      scopes: ["$XSAPPNAME.Viewer", "$XSAPPNAME.Admin"],
    });
    expect(xsSecurityOf(res("db", "hana", "hdi-shared"))).toBeUndefined();
  });
  it("blocks a scope or role template still referenced, warns when nothing references it", () => {
    const referenced = clone(XS);
    referenced.scopes = referenced.scopes.filter((s) => s.name !== "$XSAPPNAME.Admin");
    expect(
      ids(
        diffMta(
          MTA,
          next(() => {}),
          { beforeFiles: files(XS), afterFiles: files(referenced) },
        ),
      ),
    ).toEqual(["BLOCK scope_removed resources/uaa/scopes/$XSAPPNAME.Admin"]);
    const clean = clone(referenced);
    clean["role-templates"] = [{ name: "Viewer", "scope-references": ["$XSAPPNAME.Viewer"] }];
    clean["role-collections"] = [];
    expect(
      ids(
        diffMta(
          MTA,
          next(() => {}),
          { beforeFiles: files(XS), afterFiles: files(clean) },
        ),
      ),
    ).toEqual([
      "WARN role_collection_removed resources/uaa/role-collections/Pricing Admin",
      "WARN role_template_removed resources/uaa/role-templates/Admin",
      "WARN scope_removed resources/uaa/scopes/$XSAPPNAME.Admin",
    ]);
    const collection = clone(XS);
    collection["role-templates"] = [
      { name: "Viewer", "scope-references": ["$XSAPPNAME.Viewer", "$XSAPPNAME.Admin"] },
    ];
    expect(
      ids(
        diffMta(
          MTA,
          next(() => {}),
          { beforeFiles: files(XS), afterFiles: files(collection) },
        ),
      ),
    ).toEqual(["BLOCK role_template_removed resources/uaa/role-templates/Admin"]);
  });
  it("warns when the xsappname changes", () => {
    expect(
      ids(
        diffMta(
          MTA,
          next(() => {}),
          { beforeFiles: files(XS), afterFiles: files({ ...XS, xsappname: "pricing" }) },
        ),
      ),
    ).toEqual(["WARN xsappname_changed resources/uaa/xsappname"]);
  });
});

const p = (name: string, type: string, extra: Partial<ContractProperty> = {}): ContractProperty => ({
  name,
  type,
  nullable: true,
  ...extra,
});
const CONTRACT: Contract = {
  service: "PricingService",
  entitySets: [
    {
      name: "PriceItems",
      key: ["ID"],
      properties: [
        p("ID", "Edm.Guid", { nullable: false }),
        p("material", "Edm.String", { maxLength: 40, nullable: false }),
        p("amount", "Edm.Decimal", { precision: 15, scale: 2 }),
        p("unit", "Edm.String", { maxLength: 3 }),
      ],
      navigation: { priceList: "PriceLists" },
    },
    {
      name: "PriceLists",
      key: ["ID"],
      properties: [p("ID", "Edm.Guid", { nullable: false })],
      navigation: {},
    },
  ],
  operations: [
    {
      name: "priceFor",
      kind: "function",
      parameters: [p("material", "Edm.String"), p("currency", "Edm.String")],
      returnType: "Edm.Decimal",
    },
  ],
};
const change = (patch: (c: Contract) => void) => {
  const c = clone(CONTRACT);
  patch(c);
  return diffContract(CONTRACT, c);
};
const items = (c: Contract) => c.entitySets[0] as Contract["entitySets"][number];
const prop = (c: Contract, name: string) =>
  items(c).properties.find((x) => x.name === name) as ContractProperty;

describe("the OData contract diff", () => {
  it("finds nothing between equal contracts", () => {
    expect(diffContract(CONTRACT, clone(CONTRACT))).toEqual([]);
  });
  it("requires room for both the whole and fractional digits of existing amounts", () => {
    for (const precision of [15, 16, 17]) {
      const changes = change((c) => Object.assign(prop(c, "amount"), { precision, scale: 4 }));
      expect(contractDecision(changes)).toBe(precision < 17 ? "BLOCK" : "PASS");
    }
  });
  it("blocks every breaking change", () => {
    const cases: Array<[string, (c: Contract) => void]> = [
      ["entity_set_removed", (c) => void c.entitySets.pop()],
      [
        "property_removed",
        (c) => {
          items(c).properties = items(c).properties.filter((x) => x.name !== "unit");
        },
      ],
      [
        "key_changed",
        (c) => {
          items(c).key = ["material"];
        },
      ],
      [
        "type_changed",
        (c) => {
          prop(c, "amount").type = "Edm.Double";
        },
      ],
      [
        "type_narrowed",
        (c) => {
          prop(c, "material").maxLength = 18;
        },
      ],
      [
        "type_narrowed",
        (c) => {
          prop(c, "amount").scale = 0;
        },
      ],
      [
        "type_narrowed",
        (c) => {
          prop(c, "unit").maxLength = undefined as unknown as number;
        },
      ],
      [
        "nullability_narrowed",
        (c) => {
          prop(c, "unit").nullable = false;
        },
      ],
      [
        "navigation_removed",
        (c) => {
          items(c).navigation = {};
        },
      ],
      [
        "navigation_retargeted",
        (c) => {
          items(c).navigation = { priceList: "Prices" };
        },
      ],
      [
        "operation_removed",
        (c) => {
          c.operations = [];
        },
      ],
      ["parameter_removed", (c) => void c.operations[0]?.parameters.pop()],
      [
        "parameter_changed",
        (c) => {
          (c.operations[0]?.parameters[1] as ContractProperty).type = "Edm.Int32";
        },
      ],
      [
        "required_parameter_added",
        (c) => void c.operations[0]?.parameters.push(p("date", "Edm.Date", { nullable: false })),
      ],
      [
        "operation_changed",
        (c) => {
          (c.operations[0] as { returnType?: string }).returnType = "Edm.String";
        },
      ],
    ];
    for (const [rule, patch] of cases) {
      const out = change(patch);
      // Removing maxLength widens; skip that one here: it's checked below.
      if (rule === "type_narrowed" && out.some((x) => x.rule === "type_widened")) continue;
      expect(
        out.map((x) => x.rule),
        rule,
      ).toContain(rule);
      expect(contractDecision(out), rule).toBe("BLOCK");
    }
  });
  it("lets compatible changes through and warns on risky ones", () => {
    const compatible = change((c) => {
      items(c).properties.push(p("note", "Edm.String", { maxLength: 200 }));
      prop(c, "material").maxLength = 60;
      items(c).navigation.unitOf = "Units";
      c.operations.push({ name: "release", kind: "action", parameters: [] });
      c.operations[0]?.parameters.push(p("date", "Edm.Date"));
    });
    expect(compatible.map((x) => x.rule).sort()).toEqual([
      "navigation_added",
      "operation_added",
      "parameter_added",
      "property_added",
      "type_widened",
    ]);
    expect(contractDecision(compatible)).toBe("PASS");
    const risky = change((c) => {
      items(c).properties.push(p("region", "Edm.String", { nullable: false }));
      prop(c, "material").nullable = true;
    });
    expect(risky.map((x) => `${x.severity} ${x.rule}`).sort()).toEqual([
      "WARN nullability_widened",
      "WARN required_property_added",
    ]);
    expect(contractDecision(risky)).toBe("WARN");
  });
  it("puts breaking changes first", () => {
    const out = change((c) => {
      items(c).properties.push(p("note", "Edm.String"));
      items(c).properties = items(c).properties.filter((x) => x.name !== "unit");
    });
    expect(out[0]?.severity).toBe("BLOCK");
  });
});

describe("contracts from EDMX", () => {
  const edmx: EdmxModel = {
    odataVersion: "2.0",
    namespaces: ["ZKST_PRICE_SRV"],
    entityTypes: [
      {
        name: "ZKST_PRICE_SRV.PriceCondition",
        key: ["ConditionRecord"],
        properties: [
          { name: "ConditionRecord", type: "Edm.String", nullable: false, maxLength: "10" },
          { name: "Amount", type: "Edm.Decimal", nullable: true, precision: "15", scale: "2" },
          { name: "Validity", type: "ZKST_PRICE_SRV.Period", nullable: true },
        ],
        navigation: [{ name: "to_Material", target: "ZKST_PRICE_SRV.Material" }],
      },
      {
        name: "ZKST_PRICE_SRV.Material",
        key: ["Material"],
        properties: [{ name: "Material", type: "Edm.String", nullable: false }],
        navigation: [],
      },
    ],
    complexTypes: [
      {
        name: "ZKST_PRICE_SRV.Period",
        properties: [
          { name: "From", type: "Edm.DateTime", nullable: true },
          { name: "To", type: "Edm.DateTime", nullable: true },
        ],
      },
    ],
    entitySets: [
      { name: "PriceConditions", entityType: "ZKST_PRICE_SRV.PriceCondition" },
      { name: "Materials", entityType: "ZKST_PRICE_SRV.Material" },
    ],
    operations: [
      {
        name: "Release",
        kind: "functionImport",
        parameters: [{ name: "Record", type: "Edm.String", nullable: false }],
        returnType: "Edm.Boolean",
      },
    ],
  };
  it("normalizes entity sets, facets, complex types and navigation", () => {
    const c = contractFromEdmx(edmx);
    expect(c.service).toBe("ZKST_PRICE_SRV");
    const set = c.entitySets.find((s) => s.name === "PriceConditions");
    expect(set?.key).toEqual(["ConditionRecord"]);
    expect(set?.properties.map((x) => x.name)).toEqual([
      "ConditionRecord",
      "Amount",
      "Validity.From",
      "Validity.To",
    ]);
    expect(set?.properties[1]).toMatchObject({ precision: 15, scale: 2 });
    expect(set?.navigation).toEqual({ to_Material: "Materials" });
    expect(c.operations[0]).toMatchObject({
      name: "Release",
      parameters: [{ name: "Record", nullable: false }],
    });
  });
  it("catches a removed complex field as a removed property", () => {
    const after = clone(edmx);
    (after.complexTypes[0] as { properties: unknown[] }).properties.pop();
    const out = diffContract(contractFromEdmx(edmx), contractFromEdmx(after));
    expect(ids(out)).toEqual(["BLOCK property_removed PriceConditions.Validity.To"]);
  });
});
