import { XMLParser } from "fast-xml-parser";

/**
 * An OData contract from EDMX metadata, V2 or V4: entity types with keys and properties, complex
 * types, entity sets and operations. This is what the OData contract diff (M6) compares.
 */

export interface EdmProperty {
  name: string;
  type: string;
  nullable: boolean;
  maxLength?: string | undefined;
  precision?: string | undefined;
  scale?: string | undefined;
}

export interface EdmEntityType {
  /** Qualified: Namespace.Name. */
  name: string;
  key: string[];
  properties: EdmProperty[];
  navigation: Array<{ name: string; target?: string | undefined }>;
}

export interface EdmOperation {
  name: string;
  kind: "function" | "action" | "functionImport" | "actionImport";
  parameters: EdmProperty[];
  returnType?: string | undefined;
  httpMethod?: string | undefined;
}

export interface EdmxModel {
  /** OData version: "2.0" for EDMX 1.0, "4.0" for EDMX 4.0. */
  odataVersion: string;
  namespaces: string[];
  entityTypes: EdmEntityType[];
  complexTypes: Array<{ name: string; properties: EdmProperty[] }>;
  entitySets: Array<{ name: string; entityType: string }>;
  operations: EdmOperation[];
}

const REPEATED = new Set([
  "Schema",
  "EntityType",
  "ComplexType",
  "Property",
  "PropertyRef",
  "NavigationProperty",
  "EntityContainer",
  "EntitySet",
  "Singleton",
  "FunctionImport",
  "ActionImport",
  "Function",
  "Action",
  "Parameter",
  "Association",
  "End",
  "Reference",
  "Include",
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (name) => REPEATED.has(name),
});

type Node = Record<string, unknown>;
const node = (v: unknown): Node => (v && typeof v === "object" && !Array.isArray(v) ? (v as Node) : {});
const list = (v: unknown): Node[] => (Array.isArray(v) ? v.map(node) : v ? [node(v)] : []);
const attr = (n: Node, a: string): string | undefined => {
  const v = n[`@_${a}`];
  return typeof v === "string" ? v : undefined;
};

function property(p: Node): EdmProperty {
  return {
    name: attr(p, "Name") ?? "",
    type: attr(p, "Type") ?? "",
    // OData: Nullable defaults to true.
    nullable: attr(p, "Nullable") !== "false",
    maxLength: attr(p, "MaxLength"),
    precision: attr(p, "Precision"),
    scale: attr(p, "Scale"),
  };
}

export function parseEdmx(xml: string): EdmxModel {
  const doc = node(parser.parse(xml.replace(/^﻿/, "")));
  const edmx = node(doc.Edmx);
  const version = attr(edmx, "Version") ?? "";
  const ds = node(edmx.DataServices);
  // EDMX 4.0 is OData V4; EDMX 1.0 carries V1 or V2, which DataServiceVersion tells apart.
  const odataVersion = version === "4.0" ? "4.0" : attr(ds, "DataServiceVersion") === "1.0" ? "1.0" : "2.0";
  const model: EdmxModel = {
    odataVersion,
    namespaces: [],
    entityTypes: [],
    complexTypes: [],
    entitySets: [],
    operations: [],
  };
  // V2 associations name their ends' types; navigation properties name the association and role.
  const assocEnds = new Map<string, Map<string, string>>();
  for (const schema of list(ds.Schema)) {
    const ns = attr(schema, "Namespace") ?? "";
    for (const a of list(schema.Association)) {
      const ends = new Map<string, string>();
      for (const e of list(a.End)) ends.set(attr(e, "Role") ?? "", attr(e, "Type") ?? "");
      assocEnds.set(`${ns}.${attr(a, "Name") ?? ""}`, ends);
    }
  }
  for (const schema of list(ds.Schema)) {
    const ns = attr(schema, "Namespace") ?? "";
    model.namespaces.push(ns);
    for (const t of list(schema.EntityType)) {
      model.entityTypes.push({
        name: `${ns}.${attr(t, "Name") ?? ""}`,
        key: list(node(t.Key).PropertyRef).map((k) => attr(k, "Name") ?? ""),
        properties: list(t.Property).map(property),
        navigation: list(t.NavigationProperty).map((n) => {
          const rel = attr(n, "Relationship");
          const target =
            attr(n, "Type") ?? (rel ? assocEnds.get(rel)?.get(attr(n, "ToRole") ?? "") : undefined);
          return { name: attr(n, "Name") ?? "", target };
        }),
      });
    }
    for (const t of list(schema.ComplexType))
      model.complexTypes.push({
        name: `${ns}.${attr(t, "Name") ?? ""}`,
        properties: list(t.Property).map(property),
      });
    for (const kind of ["Function", "Action"] as const)
      for (const f of list(schema[kind]))
        model.operations.push({
          name: `${ns}.${attr(f, "Name") ?? ""}`,
          kind: kind === "Function" ? "function" : "action",
          parameters: list(f.Parameter).map(property),
          returnType: attr(node(f.ReturnType), "Type"),
        });
    for (const c of list(schema.EntityContainer)) {
      for (const s of [...list(c.EntitySet), ...list(c.Singleton)])
        model.entitySets.push({
          name: attr(s, "Name") ?? "",
          entityType: attr(s, "EntityType") ?? attr(s, "Type") ?? "",
        });
      for (const f of list(c.FunctionImport))
        model.operations.push({
          name: attr(f, "Name") ?? "",
          kind: "functionImport",
          parameters: list(f.Parameter).map(property),
          returnType: attr(f, "ReturnType") ?? attr(f, "Function"),
          httpMethod: attr(f, "HttpMethod"),
        });
      for (const a of list(c.ActionImport))
        model.operations.push({
          name: attr(a, "Name") ?? "",
          kind: "actionImport",
          parameters: [],
          returnType: attr(a, "Action"),
        });
    }
  }
  if (model.namespaces.length === 0) throw new Error("EDMX has no schema");
  return model;
}
