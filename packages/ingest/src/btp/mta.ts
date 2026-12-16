import { parse } from "yaml";

/** An MTA descriptor (`mta.yaml`): modules, resources and what they require and provide. */

export interface MtaDependency {
  name: string;
  parameters?: Record<string, unknown> | undefined;
  properties?: Record<string, unknown> | undefined;
}

export interface MtaModule {
  name: string;
  type: string;
  path?: string | undefined;
  requires: MtaDependency[];
  provides: MtaDependency[];
  parameters: Record<string, unknown>;
  buildParameters: Record<string, unknown>;
}

export interface MtaResource {
  name: string;
  type: string;
  parameters: Record<string, unknown>;
  properties: Record<string, unknown>;
  requires: MtaDependency[];
}

export interface MtaModel {
  id: string;
  version: string;
  schemaVersion: string;
  description?: string | undefined;
  parameters: Record<string, unknown>;
  modules: MtaModule[];
  resources: MtaResource[];
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

function deps(v: unknown): MtaDependency[] {
  return arr(v)
    .map((d) => {
      const dep: MtaDependency = { name: str(d.name) };
      if (d.parameters) dep.parameters = obj(d.parameters);
      if (d.properties) dep.properties = obj(d.properties);
      return dep;
    })
    .filter((d) => d.name !== "");
}

export function parseMta(text: string): MtaModel {
  const doc = obj(parse(text, { prettyErrors: false }));
  const id = str(doc.ID);
  if (id === "") throw new Error("mta.yaml has no ID");
  return {
    id,
    version: str(doc.version),
    schemaVersion: str(doc._schema_version ?? doc["_schema-version"]),
    description: str(doc.description) || undefined,
    parameters: obj(doc.parameters),
    modules: arr(doc.modules).map((m) => ({
      name: str(m.name),
      type: str(m.type),
      path: str(m.path) || undefined,
      requires: deps(m.requires),
      provides: deps(m.provides),
      parameters: obj(m.parameters),
      buildParameters: obj(m["build-parameters"]),
    })),
    resources: arr(doc.resources).map((r) => ({
      name: str(r.name),
      type: str(r.type),
      parameters: obj(r.parameters),
      properties: obj(r.properties),
      requires: deps(r.requires),
    })),
  };
}
