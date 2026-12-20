/**
 * A CAP service's OData contract from its CDS model (plan P11): each service entity resolved to the
 * elements a consumer sees. Projections follow `using` aliases to their source entities, aspects
 * (`managed`, `cuid` and the project's own) add their elements, named types resolve to built-ins,
 * and select lists apply their columns, aliases, `key`, declared types, `*` and `excluding`. Types
 * are given as CAP exposes them in OData V4 (`String(10)` → Edm.String, MaxLength 10).
 *
 * Not modeled: draft entities and actions, foreign keys of managed associations, `extend` and
 * `annotate` (annotations never change the contract here), localized texts entities.
 */
import type { Contract, ContractEntitySet, ContractOperation, ContractProperty } from "./contract";
import type { CdsElement, CdsEntity, CdsModel, CdsOperation } from "./model";

/** CDS built-in types and the EDM type CAP exposes them as. */
const EDM: Record<string, string> = {
  UUID: "Edm.Guid",
  String: "Edm.String",
  LargeString: "Edm.String",
  Integer: "Edm.Int32",
  Int32: "Edm.Int32",
  Integer64: "Edm.Int64",
  Int64: "Edm.Int64",
  Int16: "Edm.Int16",
  UInt8: "Edm.Byte",
  Decimal: "Edm.Decimal",
  DecimalFloat: "Edm.Decimal",
  Double: "Edm.Double",
  Boolean: "Edm.Boolean",
  Date: "Edm.Date",
  Time: "Edm.TimeOfDay",
  DateTime: "Edm.DateTimeOffset",
  Timestamp: "Edm.DateTimeOffset",
  Binary: "Edm.Binary",
  LargeBinary: "Edm.Binary",
};
const LENGTH_TYPES = new Set(["String", "Binary"]);
const DECIMAL_TYPES = new Set(["Decimal"]);

const el = (name: string, type: string, extra: Partial<CdsElement> = {}): CdsElement => ({
  name,
  key: false,
  type,
  ...extra,
});

/** What `@sap/cds/common` defines, so models that use it resolve without it. */
const COMMON_ASPECTS: Record<string, CdsElement[]> = {
  cuid: [el("ID", "UUID", { key: true })],
  managed: [
    el("createdAt", "Timestamp"),
    el("createdBy", "String", { args: [255] }),
    el("modifiedAt", "Timestamp"),
    el("modifiedBy", "String", { args: [255] }),
  ],
  temporal: [el("validFrom", "Timestamp"), el("validTo", "Timestamp")],
  CodeList: [el("name", "String", { args: [255] }), el("descr", "String", { args: [1000] })],
};
const COMMON_TYPES: Record<string, CdsElement> = {
  User: el("", "String", { args: [255] }),
  Currency: el("", "Association", { target: "sap.common.Currencies" }),
  Country: el("", "Association", { target: "sap.common.Countries" }),
  Language: el("", "Association", { target: "sap.common.Languages" }),
  Timezone: el("", "Association", { target: "sap.common.Timezones" }),
};

const last = (name: string) => name.slice(name.lastIndexOf(".") + 1);
const stripCds = (t: string) => (t.startsWith("cds.") ? t.slice(4) : t);
const isRelation = (e: CdsElement) => e.type === "Association" || e.type === "Composition";

interface Indexed {
  entity: CdsEntity;
  model: CdsModel;
}

class Resolver {
  readonly entities = new Map<string, Indexed>();
  readonly types = new Map<string, { type: string; args?: number[] | undefined; model: CdsModel }>();
  private readonly memo = new Map<string, CdsElement[]>();
  private readonly busy = new Set<string>();

  constructor(readonly models: readonly CdsModel[]) {
    for (const model of models) {
      for (const entity of model.entities) this.entities.set(entity.name, { entity, model });
      for (const s of model.services)
        for (const entity of s.entities) this.entities.set(entity.name, { entity, model });
      for (const t of model.types) this.types.set(t.name, { type: t.type, args: t.args, model });
    }
  }

  /** A name as written in `model`, qualified: an exact name, a `using` alias, the namespace, a suffix. */
  qualify<T>(name: string, model: CdsModel, table: Map<string, T>): string | undefined {
    if (table.has(name)) return name;
    const [head, ...rest] = name.split(".");
    for (const u of model.using) {
      const full = u.aliases?.[head as string];
      if (full) {
        const q = [full, ...rest].join(".");
        if (table.has(q)) return q;
      }
      // `using { a.b.Name } from …` makes `Name` usable on its own.
      for (const n of u.names) if (last(n) === name && table.has(n)) return n;
    }
    if (model.namespace && table.has(`${model.namespace}.${name}`)) return `${model.namespace}.${name}`;
    const tails = [...table.keys()].filter((k) => k.endsWith(`.${name}`));
    return tails.length === 1 ? tails[0] : undefined;
  }

  /** An element's type through named types: `Percentage` → Integer; `managed:createdAt` → Timestamp. */
  resolveType(e: CdsElement, model: CdsModel, depth = 0): CdsElement {
    if (isRelation(e) || depth > 6) return e;
    const type = stripCds(e.type);
    if (EDM[type]) return { ...e, type };
    const ref = /^([\w.]+):(\w+)$/.exec(type);
    if (ref) {
      const owner = this.elementsOfName(ref[1] as string, model);
      const target = owner?.find((x) => x.name === ref[2]);
      if (target) return { ...e, type: target.type, args: e.args ?? target.args, target: target.target };
    }
    const q = this.qualify(type, model, this.types);
    if (q) {
      const t = this.types.get(q) as { type: string; args?: number[] | undefined; model: CdsModel };
      return this.resolveType({ ...e, type: t.type, args: e.args ?? t.args }, t.model, depth + 1);
    }
    const common = COMMON_TYPES[last(type)];
    if (common) return { ...e, type: common.type, args: e.args ?? common.args, target: common.target };
    return e;
  }

  private elementsOfName(name: string, model: CdsModel): CdsElement[] | undefined {
    // A name imported from @sap/cds/common means its definition, even where the project has its own.
    const common = model.using.some(
      (u) => u.from === "@sap/cds/common" && (u.names.includes(name) || u.aliases?.[name] !== undefined),
    );
    if (common && COMMON_ASPECTS[last(name)]) return COMMON_ASPECTS[last(name)];
    const q = this.qualify(name, model, this.entities);
    if (q) return this.elementsOf(q);
    return COMMON_ASPECTS[last(name)];
  }

  /** Every element of an entity, aspect or projection, with types resolved. */
  elementsOf(name: string): CdsElement[] {
    const memo = this.memo.get(name);
    if (memo) return memo;
    const hit = this.entities.get(name);
    if (!hit || this.busy.has(name)) return [];
    this.busy.add(name);
    const { entity, model } = hit;
    const out = new Map<string, CdsElement>();
    for (const inc of entity.includes)
      for (const e of this.elementsOfName(inc, model) ?? []) out.set(e.name, e);
    if (entity.projectionOf) {
      const src = this.qualify(entity.projectionOf, model, this.entities);
      const base = src ? this.elementsOf(src) : [];
      for (const e of this.project(entity, base, model)) out.set(e.name, e);
    }
    for (const e of entity.elements) {
      const t = this.resolveType(e, model);
      // Targets are qualified where they are written, so paths through them resolve from anywhere.
      if (t.target) t.target = this.qualify(t.target, model, this.entities) ?? t.target;
      out.set(e.name, t);
    }
    const list = [...out.values()];
    this.busy.delete(name);
    this.memo.set(name, list);
    return list;
  }

  /** Applies a projection's select list to its source's elements. */
  private project(entity: CdsEntity, base: CdsElement[], model: CdsModel): CdsElement[] {
    const byName = new Map(base.map((e) => [e.name, e]));
    const excluded = new Set(entity.excluding ?? []);
    if (!entity.columns) return base.filter((e) => !excluded.has(e.name));
    const out = new Map<string, CdsElement>();
    if (entity.wildcard) for (const e of base) if (!excluded.has(e.name)) out.set(e.name, e);
    for (const c of entity.columns) {
      let src: CdsElement | undefined;
      if (c.ref) {
        const path = c.ref.split(".");
        src = byName.get(path[0] as string);
        for (const step of path.slice(1)) {
          if (!src?.target) {
            src = undefined;
            break;
          }
          const target = this.qualify(src.target, model, this.entities);
          src = target ? this.elementsOf(target).find((x) => x.name === step) : undefined;
        }
      }
      const name = c.alias ?? (c.ref ? last(c.ref) : undefined);
      if (!name) continue;
      // A path through an association selects the target's field, which keeps its type but isn't a key.
      const direct = c.ref !== undefined && !c.ref.includes(".");
      const e: CdsElement = src
        ? { ...src, name, key: c.key ?? (direct ? src.key : false) }
        : el(name, c.type ?? "", { key: c.key ?? false });
      if (c.type) Object.assign(e, this.resolveType({ ...e, type: c.type, args: c.args }, model));
      if (c.target) e.target = this.qualify(c.target, model, this.entities) ?? c.target;
      out.set(name, e);
    }
    return [...out.values()];
  }
}

function toProperty(e: CdsElement): ContractProperty {
  const type = stripCds(e.type);
  return {
    name: e.name,
    type: EDM[type] ?? (type === "" ? "unknown" : type),
    nullable: !(e.key || e.notNull),
    maxLength: LENGTH_TYPES.has(type) ? e.args?.[0] : undefined,
    precision: DECIMAL_TYPES.has(type) ? e.args?.[0] : undefined,
    scale: DECIMAL_TYPES.has(type) ? e.args?.[1] : undefined,
  };
}

/** The contract of every service in a CAP project (all of its CDS files, parsed). */
export function contractsFromCds(models: readonly CdsModel[]): Contract[] {
  const r = new Resolver(models);
  const out: Contract[] = [];
  for (const model of models)
    for (const service of model.services) {
      // Associations to an entity the service exposes lead to the service's entity set.
      const exposed = new Map<string, string>();
      for (const entity of service.entities) {
        const set = entity.name.slice(service.name.length + 1);
        exposed.set(entity.name, set);
        const src = entity.projectionOf ? r.qualify(entity.projectionOf, model, r.entities) : undefined;
        if (src && !exposed.has(src)) exposed.set(src, set);
      }
      const targetOf = (target: string) => {
        const q = r.qualify(target, model, r.entities) ?? target;
        return exposed.get(q) ?? last(q);
      };
      const operation = (op: CdsOperation, bound?: string): ContractOperation => ({
        name: bound ? `${bound}.${op.name}` : op.name,
        kind: op.kind,
        parameters: op.parameters.map((p) => toProperty(r.resolveType(p, model))),
        returnType: op.returns
          ? op.returns.replace(/[\w.]+$/, (t) => (r.qualify(t, model, r.entities) ? targetOf(t) : t))
          : undefined,
      });
      const entitySets: ContractEntitySet[] = [];
      const operations: ContractOperation[] = [];
      for (const entity of service.entities) {
        const set = exposed.get(entity.name) as string;
        const elements = r.elementsOf(entity.name);
        entitySets.push({
          name: set,
          key: elements.filter((e) => e.key && !isRelation(e)).map((e) => e.name),
          properties: elements.filter((e) => !isRelation(e)).map(toProperty),
          navigation: Object.fromEntries(
            elements
              .filter((e) => isRelation(e) && e.target)
              .map((e) => [
                e.name,
                e.many ? `Collection(${targetOf(e.target as string)})` : targetOf(e.target as string),
              ]),
          ),
        });
        for (const op of entity.operations ?? []) operations.push(operation(op, set));
      }
      for (const op of service.operations ?? []) operations.push(operation(op));
      out.push({ service: service.name, odataVersion: "4.0", entitySets, operations });
    }
  return out;
}
