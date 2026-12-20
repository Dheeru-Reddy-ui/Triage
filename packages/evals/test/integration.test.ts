import { describe, expect, it } from "vitest";
import { placeMatches, sample, worst } from "../src/integration/cases";
import {
  cdsProjections,
  closeOf,
  columnPieces,
  contractUnits,
  runContractCases,
} from "../src/integration/contract";
import { baselineByRule, iflowUnits, runCpiCases } from "../src/integration/cpi";
import { byOperator, integrationMetrics } from "../src/integration/eval";
import { runMtaCases } from "../src/integration/mta";
import type { CapSource, IflowArchive } from "../src/integration/sources";

/** Set I (plan P11) on a small CAP project and one iFlow written here, in the shapes SAP's samples use. */

const SCHEMA = `namespace kestrel;

entity Orders {
  key ID       : UUID;
  OrderNo      : String(10);
  Amount       : Decimal(15, 2);
  Note         : String(200) @title: 'Note';
  Placed       : Date;
  customer     : Association to Customers;
}

entity Customers {
  key ID   : UUID;
  Name     : String(80);
  Email    : String(120);
}
`;

const SERVICE = `using kestrel from '../db/schema';

service OrderService {
  entity Orders as projection on kestrel.Orders actions {
    action cancel(reason : String) returns Orders;
  };
  // Customers without their email.
  entity Customers as projection on kestrel.Customers {
    ID,
    Name as CustomerName,
  };
  entity OrderNumbers as projection on kestrel.Orders { ID, OrderNo };
}
`;

const EDMX = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="PricingService" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityContainer Name="EntityContainer">
        <EntitySet Name="Prices" EntityType="PricingService.Prices">
          <NavigationPropertyBinding Path="product" Target="Products"/>
        </EntitySet>
        <EntitySet Name="Products" EntityType="PricingService.Products"/>
        <EntitySet Name="PriceScales" EntityType="PricingService.PriceScales"/>
      </EntityContainer>
      <EntityType Name="Prices">
        <Key>
          <PropertyRef Name="ID"/>
        </Key>
        <Property Name="ID" Type="Edm.Guid" Nullable="false"/>
        <Property Name="Code" Type="Edm.String" MaxLength="10"/>
        <Property Name="Amount" Type="Edm.Decimal" Precision="15" Scale="2"/>
        <Property Name="ValidFrom" Type="Edm.Date"/>
        <NavigationProperty Name="product" Type="PricingService.Products"/>
      </EntityType>
      <EntityType Name="Products">
        <Key>
          <PropertyRef Name="ID"/>
        </Key>
        <Property Name="ID" Type="Edm.Guid" Nullable="false"/>
        <Property Name="Name" Type="Edm.String" MaxLength="80"/>
      </EntityType>
      <EntityType Name="PriceScales">
        <Key>
          <PropertyRef Name="PriceID"/>
          <PropertyRef Name="FromQuantity"/>
        </Key>
        <Property Name="PriceID" Type="Edm.Guid" Nullable="false"/>
        <Property Name="FromQuantity" Type="Edm.Int32" Nullable="false"/>
        <Property Name="Discount" Type="Edm.Decimal" Precision="5" Scale="2"/>
      </EntityType>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>
`;

const MTA = `_schema-version: '3.1'
ID: kestrel.orders
version: 1.2.0
description: Orders
parameters:
  enable-parallel-deployments: true
modules:
  - name: orders-srv
    type: nodejs
    path: gen/srv
    requires:
      - name: orders-db
      - name: orders-uaa
    provides:
      - name: srv-api
        properties:
          srv-url: \${default-url}
  - name: orders-db-deployer
    type: hdb
    path: gen/db
    requires:
      - name: orders-db
resources:
  - name: orders-db
    type: com.sap.xs.hdi-container
    parameters:
      service: hana
      service-plan: hdi-shared
  - name: orders-uaa
    type: org.cloudfoundry.managed-service
    parameters:
      service: xsuaa
      service-plan: application
      config:
        xsappname: orders
        role-collections:
          - name: OrdersViewer
            role-template-references:
              - $XSAPPNAME.Viewer
  - name: orders-destination
    type: org.cloudfoundry.managed-service
    requires:
      - name: srv-api
    parameters:
      service: destination
      service-plan: lite
`;

const CAP: CapSource = {
  source: "kestrel-cap",
  commit: "0".repeat(40),
  files: new Map([
    ["db/schema.cds", SCHEMA],
    ["srv/order-service.cds", SERVICE],
    ["srv/external/pricing.edmx", EDMX],
    ["mta.yaml", MTA],
  ]),
};

const prop = (k: string, v: string) => `<ifl:property><key>${k}</key><value>${v}</value></ifl:property>`;

const BPMN = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn2:definitions xmlns:bpmn2="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:ifl="http:///com.sap.ifl.model/Ifl.xsd" id="Definitions_1">
  <bpmn2:collaboration id="Collaboration_1" name="Default Collaboration">
    <bpmn2:extensionElements>${prop("log", "All events")}${prop("ServerTrace", "false")}</bpmn2:extensionElements>
    <bpmn2:participant id="Participant_1" ifl:type="EndpointSender" name="Shop"/>
    <bpmn2:participant id="Participant_2" ifl:type="EndpointRecevier" name="ERP"/>
    <bpmn2:participant id="Participant_3" ifl:type="EndpointRecevier" name="Pricing"/>
    <bpmn2:participant id="Participant_Process_1" ifl:type="IntegrationProcess" name="Integration Process" processRef="Process_1"/>
    <bpmn2:messageFlow id="MessageFlow_1" name="HTTPS" sourceRef="Participant_1" targetRef="StartEvent_1">
      <bpmn2:extensionElements>${prop("ComponentType", "HTTPS")}${prop("Direction", "Sender")}${prop("ComponentVersion", "1.5")}${prop("urlPath", "/orders")}${prop("xsrfProtection", "1")}</bpmn2:extensionElements>
    </bpmn2:messageFlow>
    <bpmn2:messageFlow id="MessageFlow_2" name="HTTP" sourceRef="ServiceTask_1" targetRef="Participant_2">
      <bpmn2:extensionElements>${prop("ComponentType", "HTTP")}${prop("Direction", "Receiver")}${prop("ComponentVersion", "1.15")}${prop("httpAddressWithoutQuery", "https://erp.kestrel-retail.com/sap/opu/odata")}${prop("httpRequestTimeout", "60000")}${prop("credentialName", "ERP_USER")}${prop("authenticationMethod", "Basic")}</bpmn2:extensionElements>
    </bpmn2:messageFlow>
    <bpmn2:messageFlow id="MessageFlow_3" name="HTTP" sourceRef="ServiceTask_2" targetRef="Participant_3">
      <bpmn2:extensionElements>${prop("ComponentType", "HTTP")}${prop("Direction", "Receiver")}${prop("ComponentVersion", "1.15")}${prop("httpAddressWithoutQuery", "{{PricingEndpoint}}")}${prop("credentialName", "PRICING_USER")}${prop("authenticationMethod", "Basic")}</bpmn2:extensionElements>
    </bpmn2:messageFlow>
  </bpmn2:collaboration>
  <bpmn2:process id="Process_1" name="Integration Process">
    <bpmn2:startEvent id="StartEvent_1" name="Start"/>
    <bpmn2:callActivity id="CallActivity_1" name="Prepare order">
      <bpmn2:extensionElements>${prop("activityType", "Script")}${prop("subActivityType", "GroovyScript")}${prop("script", "prepare.groovy")}</bpmn2:extensionElements>
    </bpmn2:callActivity>
    <bpmn2:callActivity id="CallActivity_2" name="Map order">
      <bpmn2:extensionElements>${prop("activityType", "Mapping")}${prop("mappinguri", "dir://mmap/src/main/resources/mapping/Order.mmap")}</bpmn2:extensionElements>
    </bpmn2:callActivity>
    <bpmn2:serviceTask id="ServiceTask_1" name="Send to ERP">
      <bpmn2:extensionElements>${prop("activityType", "ExternalCall")}</bpmn2:extensionElements>
    </bpmn2:serviceTask>
    <bpmn2:serviceTask id="ServiceTask_2" name="Get price">
      <bpmn2:extensionElements>${prop("activityType", "ExternalCall")}</bpmn2:extensionElements>
    </bpmn2:serviceTask>
    <bpmn2:subProcess id="SubProcess_1" name="Exception Subprocess">
      <bpmn2:extensionElements>${prop("activityType", "ErrorEventSubProcessTemplate")}</bpmn2:extensionElements>
      <bpmn2:endEvent id="EndEvent_2" name="Error End"/>
    </bpmn2:subProcess>
    <bpmn2:endEvent id="EndEvent_1" name="End"/>
  </bpmn2:process>
</bpmn2:definitions>`;

const SCRIPT = `import com.sap.gateway.ip.core.customdev.util.Message

def Message processData(Message message) {
    def body = message.getBody(String)
    message.setHeader("X-Order-Length", body.length().toString())
    return message
}
`;

const FILES: Record<string, string> = {
  "META-INF/MANIFEST.MF":
    "Manifest-Version: 1.0\r\nBundle-SymbolicName: Order_Sync; singleton:=true\r\nBundle-Name: Order Sync\r\nBundle-Version: 1.0.3\r\n",
  "src/main/resources/parameters.prop": "PricingEndpoint=https\\://pricing.kestrel-retail.com/api\n",
  "src/main/resources/parameters.propdef": "<parameters/>",
  "src/main/resources/scenarioflows/integrationflow/Order_Sync.iflw": BPMN,
  "src/main/resources/script/prepare.groovy": SCRIPT,
  "src/main/resources/mapping/Order.mmap": "<mapping/>",
};

const ARCHIVE: IflowArchive = {
  source: "kestrel-cpi",
  commit: "0".repeat(40),
  path: "Order_Sync.zip",
  entries: Object.entries(FILES).map(([name, text]) => ({ name, data: Buffer.from(text) })),
};

describe("set I helpers", () => {
  it("matches a change at its place or a part of it", () => {
    expect(placeMatches("S:Orders.Amount", "S:Orders.Amount")).toBe(true);
    expect(placeMatches("S:Orders.Amount", "S:Orders")).toBe(true);
    expect(placeMatches("S:Orders.cancel(reason)", "S:Orders.cancel")).toBe(true);
    expect(placeMatches("S:OrdersArchive", "S:Orders")).toBe(false);
    expect(placeMatches(undefined, "S:Orders")).toBe(false);
    expect(placeMatches(undefined, undefined)).toBe(true);
  });
  it("takes the worst severity, and samples the same cases for the same seed", () => {
    expect(worst([])).toBe("PASS");
    expect(worst(["INFO", "WARN"])).toBe("WARN");
    expect(worst(["WARN", "BLOCK", "INFO"])).toBe("BLOCK");
    const xs = Array.from({ length: 50 }, (_, i) => i);
    expect(sample(xs, 5, "op")).toEqual(sample(xs, 5, "op"));
    expect(sample(xs, 5, "op")).not.toEqual(sample(xs, 5, "other"));
    expect(sample(xs, 80, "op")).toHaveLength(50);
  });
  it("reads a select list's columns past comments, annotations and expressions", () => {
    expect(columnPieces(" ID, Name ")).toEqual(["ID", "Name"]);
    expect(
      columnPieces(
        "\n  key ID, // the key\n  @title: 'Mail, work' Email as Mail,\n  /* gone */ to_X.Y as Z,\n  *\n",
      ),
    ).toEqual(["key ID", "Email as Mail", "to_X.Y as Z", "*"]);
  });
  it("finds a CDS block's end past braces in strings and comments", () => {
    const src = "service S { /* } */ entity A { x : String; } // }\n @title: '}' entity B {} }";
    expect(closeOf(src, src.indexOf("{"))).toBe(src.length - 1);
  });
  it("reads a service's projections with their columns and actions", () => {
    const projections = cdsProjections(CAP.files);
    expect(projections.map((p) => [p.service, p.set, p.entity])).toEqual([
      ["OrderService", "Orders", "Orders"],
      ["OrderService", "Customers", "Customers"],
      ["OrderService", "OrderNumbers", "Orders"],
    ]);
    const [orders, customers, numbers] = projections;
    // Each statement starts after the one before it: Customers' comment is its own, Orders' block isn't.
    expect(SERVICE.slice(customers?.start, customers?.end).trimStart()).toMatch(/^\/\/ Customers without/);
    expect(SERVICE.slice(orders?.start, orders?.end)).not.toContain("Customers");
    expect(orders?.columns).toBe("all");
    expect(orders?.actions.map((a) => a.name)).toEqual(["cancel"]);
    expect(customers?.columns).toEqual(
      new Map([
        ["ID", "ID"],
        ["Name", "CustomerName"],
      ]),
    );
    expect(customers?.columnLines.map((c) => [c.element, c.alias])).toEqual([
      ["ID", false],
      ["Name", true],
    ]);
    // One line: what it exposes is read, though no operator edits it.
    expect(numbers?.columns).toEqual(
      new Map([
        ["ID", "ID"],
        ["OrderNo", "OrderNo"],
      ]),
    );
    expect(numbers?.columnLines).toEqual([]);
  });
});

describe("set I on a small CAP project and iFlow", () => {
  const contract = runContractCases(contractUnits([CAP]), 3);
  const { units, ctx } = iflowUnits([ARCHIVE]);
  const cpi = runCpiCases(units, ctx, 3);
  const mta = runMtaCases([CAP], 3);
  const all = [...contract, ...cpi, ...mta];

  it("builds cases for the contract, CPI and MTA operators", () => {
    const ops = new Set(all.map((c) => c.op));
    for (const op of [
      "edmx.remove_property",
      "edmx.narrow_max_length",
      "edmx.narrow_precision",
      "edmx.drop_key_property",
      "edmx.remove_navigation",
      "edmx.widen_max_length",
      "cds.remove_element",
      "cds.narrow_string",
      "cds.make_required",
      "cds.remove_column",
      "cds.rename_alias",
      "cds.remove_action",
      "cds.drop_action_parameter",
      "cds.comment",
      "cpi.qa_endpoint",
      "cpi.qa_endpoint_in_tenant",
      "cpi.prod_endpoint_in_tenant",
      "cpi.server_trace_on",
      "cpi.secret_in_adapter",
      "cpi.csrf_off",
      "cpi.drop_exception_subprocess",
      "cpi.attach_payload",
      "cpi.groovy_eval",
      "cpi.change_mapping",
      "cpi.script_comment",
      "mta.lower_version",
      "mta.break_requirement",
      "mta.change_service",
      "mta.remove_role_collection",
      "mta.add_binding",
    ])
      expect(ops, op).toContain(op);
  });

  it("blocks every breaking mutation and no harmless one, at the expected place", () => {
    const wrong = all.filter((c) => !c.correct || !c.exact);
    expect(wrong.map((c) => `${c.op} ${c.site}: ${c.decision}, found ${c.found.join(", ")}`)).toEqual([]);
    const m = integrationMetrics(all);
    expect(m.contractCaught.value).toBe(1);
    expect(m.cpiCaught.value).toBe(1);
    expect(m.falseBlock.value).toBe(0);
    expect(m.decisions.value).toBe(1);
  });

  it("puts script findings on the line the mutation wrote", () => {
    const script = cpi.filter((c) => c.expected.line !== undefined);
    expect(script.length).toBeGreaterThan(0);
    // `def Message processData` is line 3: the operators write from line 4, one to three lines.
    for (const c of script) expect(c.expected.line, c.op).toBeGreaterThanOrEqual(4);
    for (const c of script) expect(c.expected.line, c.op).toBeLessThanOrEqual(6);
  });

  it("counts cases by operator and the rules on the unmutated iFlow", () => {
    const ops = byOperator(all);
    expect(ops.reduce((n, o) => n + o.n, 0)).toBe(all.length);
    // The sample ships its endpoint, so nothing is missing; the ERP host is a production one.
    expect(baselineByRule(units)).toEqual({});
  });
});
