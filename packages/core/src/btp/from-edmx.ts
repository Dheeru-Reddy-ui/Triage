/**
 * An OData service's contract from its EDMX metadata (V2 or V4). Properties of a complex type expand
 * to dotted paths (`Address.Street`), so a change inside the complex type shows on every property
 * that uses it.
 */
import type { Contract, ContractProperty } from "./contract";
import type { EdmProperty, EdmxModel } from "./model";

/** "Max", "variable" and "floating" are no limit. */
const num = (v: string | undefined): number | undefined => {
  if (v === undefined || !/^\d+$/.test(v)) return undefined;
  return Number(v);
};

const unqualified = (name: string) => name.slice(name.lastIndexOf(".") + 1);

export function contractFromEdmx(m: EdmxModel, service?: string): Contract {
  const lookup = <T extends { name: string }>(xs: readonly T[]) => {
    const map = new Map<string, T>();
    for (const x of xs) {
      map.set(x.name, x);
      map.set(unqualified(x.name), x);
    }
    return map;
  };
  const entityTypes = lookup(m.entityTypes);
  const complexTypes = lookup(m.complexTypes);

  const expand = (p: EdmProperty, prefix: string, depth: number, out: ContractProperty[]) => {
    const complex = complexTypes.get(p.type) ?? complexTypes.get(unqualified(p.type));
    if (complex && depth < 4) {
      for (const c of complex.properties) expand(c, `${prefix}${p.name}.`, depth + 1, out);
      return;
    }
    out.push({
      name: `${prefix}${p.name}`,
      type: p.type,
      nullable: p.nullable,
      maxLength: num(p.maxLength),
      precision: num(p.precision),
      scale: num(p.scale),
    });
  };
  const properties = (ps: readonly EdmProperty[]) => {
    const out: ContractProperty[] = [];
    for (const p of ps) expand(p, "", 0, out);
    return out;
  };

  // Navigation leads to the entity set that exposes the target type, as consumers address it.
  const setOfType = new Map<string, string>();
  for (const s of m.entitySets)
    for (const name of [s.entityType, unqualified(s.entityType)])
      if (!setOfType.has(name)) setOfType.set(name, s.name);
  const setOf = (type: string) =>
    setOfType.get(type) ?? setOfType.get(unqualified(type)) ?? unqualified(type);
  // A collection stays one, so a change of cardinality reads as a retarget.
  const targetOf = (target: string | undefined) => {
    if (!target) return "";
    const many = /^Collection\((.*)\)$/.exec(target);
    return many ? `Collection(${setOf(many[1] as string)})` : setOf(target);
  };

  return {
    service: service ?? m.namespaces[0] ?? "service",
    odataVersion: m.odataVersion,
    entitySets: m.entitySets.map((s) => {
      const t = entityTypes.get(s.entityType) ?? entityTypes.get(unqualified(s.entityType));
      return {
        name: s.name,
        key: t?.key ?? [],
        properties: properties(t?.properties ?? []),
        navigation: Object.fromEntries((t?.navigation ?? []).map((n) => [n.name, targetOf(n.target)])),
      };
    }),
    operations: m.operations.map((o) => ({
      name: o.name,
      kind: o.kind,
      parameters: properties(o.parameters),
      returnType: o.returnType,
    })),
  };
}
