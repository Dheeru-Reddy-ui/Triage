import { describe, expect, it } from "vitest";
import { parseCds, tokenize } from "../src/btp/cds";
import { parseEdmx } from "../src/btp/edmx";
import { parseMta } from "../src/btp/mta";

describe("mta.yaml", () => {
  it("reads modules, resources and their dependencies", () => {
    const m = parseMta(`_schema-version: "3.2"
ID: demo.app
version: 1.2.0
parameters:
  enable-parallel-deployments: true
modules:
  - name: demo-srv
    type: nodejs
    path: gen/srv
    requires:
      - name: demo-db
      - name: demo-uaa
        parameters: { role: admin }
    provides:
      - name: srv-api
        properties: { srv-url: "\${default-url}" }
    build-parameters: { builder: npm-ci }
resources:
  - name: demo-db
    type: com.sap.xs.hdi-container
    parameters: { service: hana }
`);
    expect(m).toMatchObject({ id: "demo.app", version: "1.2.0", schemaVersion: "3.2" });
    expect(m.modules[0]).toEqual({
      name: "demo-srv",
      type: "nodejs",
      path: "gen/srv",
      requires: [{ name: "demo-db" }, { name: "demo-uaa", parameters: { role: "admin" } }],
      // MTA placeholders such as \${default-url} stay as written.
      provides: [{ name: "srv-api", properties: { "srv-url": ["$", "{default-url}"].join("") } }],
      parameters: {},
      buildParameters: { builder: "npm-ci" },
    });
    expect(m.resources).toEqual([
      {
        name: "demo-db",
        type: "com.sap.xs.hdi-container",
        parameters: { service: "hana" },
        properties: {},
        requires: [],
      },
    ]);
    expect(() => parseMta("modules: []")).toThrow(/no ID/);
  });
});

describe("CDS", () => {
  it("tokenizes comments, strings and delimited identifiers", () => {
    expect(tokenize("a.b // c\n/* d */ 'it''s' \"x y\" ![z]").map((t) => `${t.t}:${t.v}`)).toEqual([
      "id:a.b",
      "str:it's",
      "id:x y",
      "id:z",
    ]);
  });

  it("reads entities, keys, typed elements and relations", () => {
    const m = parseCds(`using { Currency, managed } from '@sap/cds/common';
namespace sap.fe.travel;

@title: 'Travels'
entity Travel : managed, cuid {
  key TravelUUID : UUID;
  @readonly TravelID : Integer default 0;
  BookingFee     : Decimal(16,3) default 0;
  Description    : String(1024) @mandatory;
  to_Agency      : Association to TravelAgency @mandatory;
  to_Booking     : Composition of many Booking on to_Booking.to_Travel = $self;
  tags           : many String;
  address        : { street: String; city: String; };
}

annotate Travel with @Capabilities.FilterRestrictions: { Filterable: true } {
  BeginDate @title: 'Begin';
};

aspect extra { note: String }

entity Booking {
  key BookingUUID : UUID;
  to_Travel : Association to Travel;
}

type Percentage : Integer @assert.range: [1,100];
type Address : { street: String };
`);
    expect(m.namespace).toBe("sap.fe.travel");
    expect(m.using).toEqual([{ names: ["Currency", "managed"], from: "@sap/cds/common" }]);
    // Aspects are read too (P11), marked as such: entities that include them inherit their elements.
    expect(m.entities.map((e) => [e.name, e.aspect ?? false])).toEqual([
      ["sap.fe.travel.Travel", false],
      ["sap.fe.travel.extra", true],
      ["sap.fe.travel.Booking", false],
    ]);
    const travel = m.entities[0];
    expect(travel?.includes).toEqual(["managed", "cuid"]);
    expect(travel?.elements).toEqual([
      { name: "TravelUUID", key: true, type: "UUID" },
      { name: "TravelID", key: false, type: "Integer" },
      { name: "BookingFee", key: false, type: "Decimal", args: [16, 3] },
      { name: "Description", key: false, type: "String", args: [1024] },
      { name: "to_Agency", key: false, type: "Association", target: "TravelAgency" },
      { name: "to_Booking", key: false, type: "Composition", target: "Booking", many: true },
      { name: "tags", key: false, type: "String", many: true },
      { name: "address", key: false, type: "struct" },
    ]);
    expect(m.types).toEqual([
      { name: "sap.fe.travel.Percentage", type: "Integer" },
      { name: "sap.fe.travel.Address", type: "struct" },
    ]);
  });

  it("reads services, projections and their actions", () => {
    const m = parseCds(`using { sap.fe.travel as my } from '../db/schema';
service TravelService @(path:'/processor') {
  @(restrict: [ { grant: 'READ', to: 'authenticated-user' } ])
  entity Travel as projection on my.Travel actions {
    action acceptTravel();
    action deductDiscount( percent: Percentage not null ) returns Travel;
  };
  entity Bookings as select from my.Booking { *, to_Travel.TravelID as TravelID } where BookingUUID is not null;
  @readonly entity Agencies as projection on my.TravelAgency excluding { createdBy };
  function ping() returns String;
}
`);
    expect(m.using).toEqual([
      { names: ["sap.fe.travel"], from: "../db/schema", aliases: { my: "sap.fe.travel" } },
    ]);
    expect(m.services).toHaveLength(1);
    const service = m.services[0];
    expect(service?.entities.map((e) => [e.name, e.projectionOf, e.actions])).toEqual([
      ["TravelService.Travel", "my.Travel", ["acceptTravel", "deductDiscount"]],
      ["TravelService.Bookings", "my.Booking", []],
      ["TravelService.Agencies", "my.TravelAgency", []],
    ]);
    // What the contract diff needs (P11): operations with their parameters, select lists, exclusions.
    expect(service?.entities[0]?.operations).toEqual([
      { name: "acceptTravel", kind: "action", parameters: [] },
      {
        name: "deductDiscount",
        kind: "action",
        parameters: [{ name: "percent", key: false, type: "Percentage", notNull: true }],
        returns: "Travel",
      },
    ]);
    expect(service?.entities[1]).toMatchObject({
      wildcard: true,
      columns: [{ ref: "to_Travel.TravelID", alias: "TravelID" }],
    });
    expect(service?.entities[2]?.excluding).toEqual(["createdBy"]);
    expect(service?.operations).toEqual([
      { name: "ping", kind: "function", parameters: [], returns: "String" },
    ]);
  });
});

describe("EDMX", () => {
  it("reads an OData V2 contract, navigation through associations", () => {
    const m = parseEdmx(`<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData">
 <edmx:DataServices m:DataServiceVersion="2.0">
  <Schema Namespace="API_BP" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
   <EntityType Name="A_BusinessPartnerType" sap:content-version="1">
    <Key><PropertyRef Name="BusinessPartner"/></Key>
    <Property Name="BusinessPartner" Type="Edm.String" Nullable="false" MaxLength="10"/>
    <Property Name="Amount" Type="Edm.Decimal" Precision="16" Scale="3"/>
    <NavigationProperty Name="to_Address" Relationship="API_BP.assoc_1" FromRole="FromRole_1" ToRole="ToRole_1"/>
   </EntityType>
   <EntityType Name="A_AddressType"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.String" Nullable="false"/></EntityType>
   <Association Name="assoc_1"><End Type="API_BP.A_BusinessPartnerType" Multiplicity="1" Role="FromRole_1"/><End Type="API_BP.A_AddressType" Multiplicity="*" Role="ToRole_1"/></Association>
   <EntityContainer Name="API_BP_Entities" m:IsDefaultEntityContainer="true">
    <EntitySet Name="A_BusinessPartner" EntityType="API_BP.A_BusinessPartnerType"/>
    <FunctionImport Name="Block" ReturnType="API_BP.A_BusinessPartnerType" m:HttpMethod="POST"><Parameter Name="Id" Type="Edm.String" Mode="In"/></FunctionImport>
   </EntityContainer>
  </Schema>
 </edmx:DataServices>
</edmx:Edmx>`);
    expect(m.odataVersion).toBe("2.0");
    expect(m.entityTypes[0]).toEqual({
      name: "API_BP.A_BusinessPartnerType",
      key: ["BusinessPartner"],
      properties: [
        {
          name: "BusinessPartner",
          type: "Edm.String",
          nullable: false,
          maxLength: "10",
          precision: undefined,
          scale: undefined,
        },
        {
          name: "Amount",
          type: "Edm.Decimal",
          nullable: true,
          maxLength: undefined,
          precision: "16",
          scale: "3",
        },
      ],
      navigation: [{ name: "to_Address", target: "API_BP.A_AddressType" }],
    });
    expect(m.entitySets).toEqual([{ name: "A_BusinessPartner", entityType: "API_BP.A_BusinessPartnerType" }]);
    expect(m.operations).toEqual([
      {
        name: "Block",
        kind: "functionImport",
        parameters: [
          {
            name: "Id",
            type: "Edm.String",
            nullable: true,
            maxLength: undefined,
            precision: undefined,
            scale: undefined,
          },
        ],
        returnType: "API_BP.A_BusinessPartnerType",
        httpMethod: "POST",
      },
    ]);
  });

  it("reads an OData V4 contract and refuses a document without schemas", () => {
    const m = parseEdmx(`<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
 <edmx:DataServices>
  <Schema Namespace="Svc" xmlns="http://docs.oasis-open.org/odata/ns/edm">
   <EntityType Name="Order"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Guid" Nullable="false"/>
    <NavigationProperty Name="items" Type="Collection(Svc.Item)"/></EntityType>
   <Action Name="cancel" IsBound="true"><Parameter Name="in" Type="Svc.Order"/><ReturnType Type="Edm.Boolean"/></Action>
   <EntityContainer Name="C"><EntitySet Name="Orders" EntityType="Svc.Order"/><Singleton Name="Me" Type="Svc.Order"/></EntityContainer>
  </Schema>
 </edmx:DataServices>
</edmx:Edmx>`);
    expect(m.odataVersion).toBe("4.0");
    expect(m.entityTypes[0]?.navigation).toEqual([{ name: "items", target: "Collection(Svc.Item)" }]);
    expect(m.entitySets).toEqual([
      { name: "Orders", entityType: "Svc.Order" },
      { name: "Me", entityType: "Svc.Order" },
    ]);
    expect(m.operations[0]).toMatchObject({ name: "Svc.cancel", kind: "action", returnType: "Edm.Boolean" });
    expect(() => parseEdmx("<edmx:Edmx Version='4.0'><edmx:DataServices/></edmx:Edmx>")).toThrow(/no schema/);
  });
});
