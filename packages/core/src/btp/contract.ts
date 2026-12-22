/**
 * The OData contract diff (plan P11, M6): what a consumer of a service sees, compared between two
 * versions. A contract comes from EDMX metadata (V2 or V4) or from a CAP service in CDS, normalized
 * to entity sets with typed properties, keys and navigation, and operations.
 *
 * Breaking (BLOCK): a removed entity set, property, navigation or operation; a changed key; any change
 * of a property's primitive type; a shorter maximum length, a smaller precision or scale; a property
 * that may no longer be null on write (nullable to not nullable); an operation's parameter removed,
 * retyped or made required, a required parameter added, or its return type changed. Risky (WARN): a
 * new property that must be sent (not nullable); a property that may now be null. Compatible (INFO):
 * new nullable properties, entity sets, navigation, operations and optional parameters, and longer or
 * more precise fields (SAP's release contract treats field extensions as compatible).
 */

export type ContractSeverity = "BLOCK" | "WARN" | "INFO";

export interface ContractProperty {
  name: string;
  /** Primitive type as the service declares it: Edm.String, cds.Decimal, … */
  type: string;
  nullable: boolean;
  maxLength?: number | undefined;
  precision?: number | undefined;
  scale?: number | undefined;
}

export interface ContractEntitySet {
  name: string;
  key: string[];
  properties: ContractProperty[];
  /** Navigation property name to target entity set (or type) name. */
  navigation: Record<string, string>;
}

export interface ContractOperation {
  /** Unbound: its name; bound: `EntitySet.name`. */
  name: string;
  kind: string;
  parameters: ContractProperty[];
  returnType?: string | undefined;
}

export interface Contract {
  /** Service name, or the EDMX namespace. */
  service: string;
  odataVersion?: string | undefined;
  entitySets: ContractEntitySet[];
  operations: ContractOperation[];
}

export type ContractRule =
  | "entity_set_removed"
  | "property_removed"
  | "navigation_removed"
  | "navigation_retargeted"
  | "operation_removed"
  | "operation_changed"
  | "parameter_removed"
  | "parameter_changed"
  | "required_parameter_added"
  | "parameter_added"
  | "key_changed"
  | "type_changed"
  | "type_narrowed"
  | "nullability_narrowed"
  | "required_property_added"
  | "nullability_widened"
  | "property_added"
  | "type_widened"
  | "entity_set_added"
  | "navigation_added"
  | "operation_added";

export interface ContractChange {
  rule: ContractRule;
  severity: ContractSeverity;
  /** Entity set or operation, with the property or parameter: `A_BusinessPartner.LastName`. */
  path: string;
  message: string;
  before?: string | undefined;
  after?: string | undefined;
}

const byName = <T extends { name: string }>(xs: readonly T[]) => new Map(xs.map((x) => [x.name, x]));

const describe = (p: ContractProperty): string => {
  const facets = [
    p.maxLength !== undefined ? `MaxLength=${p.maxLength}` : "",
    p.precision !== undefined ? `Precision=${p.precision}` : "",
    p.scale !== undefined ? `Scale=${p.scale}` : "",
    p.nullable ? "" : "not null",
  ].filter(Boolean);
  return facets.length ? `${p.type} (${facets.join(", ")})` : p.type;
};

/** A facet that shrank: a limit set where there was none, or a smaller limit. */
const shrank = (before: number | undefined, after: number | undefined) =>
  after !== undefined && (before === undefined || after < before);
const grew = (before: number | undefined, after: number | undefined) =>
  before !== undefined && (after === undefined || after > before);

function compareProperty(path: string, a: ContractProperty, b: ContractProperty, out: ContractChange[]) {
  const push = (rule: ContractRule, severity: ContractSeverity, message: string) =>
    out.push({ rule, severity, path, message, before: describe(a), after: describe(b) });
  if (a.type !== b.type) {
    push("type_changed", "BLOCK", `${path} changes type from ${a.type} to ${b.type}`);
    return;
  }
  // Decimal precision is shared by the integer and fractional parts. Increasing scale
  // without enough extra precision can make existing amounts unrepresentable.
  const losesDigits =
    a.type === "Edm.Decimal" &&
    a.precision !== undefined &&
    b.precision !== undefined &&
    a.scale !== undefined &&
    b.scale !== undefined &&
    b.scale > a.scale &&
    b.precision - b.scale < a.precision - a.scale;
  if (losesDigits) push("type_narrowed", "BLOCK", `${path} allows fewer digits before the decimal point`);
  for (const facet of ["maxLength", "precision", "scale"] as const) {
    if (losesDigits && facet !== "maxLength") continue;
    if (shrank(a[facet], b[facet]))
      push(
        "type_narrowed",
        "BLOCK",
        `${path} narrows its ${facet} from ${a[facet] ?? "unlimited"} to ${b[facet]}`,
      );
    else if (grew(a[facet], b[facet]))
      push(
        "type_widened",
        "INFO",
        `${path} widens its ${facet} from ${a[facet]} to ${b[facet] ?? "unlimited"}`,
      );
  }
  if (a.nullable && !b.nullable)
    push("nullability_narrowed", "BLOCK", `${path} can no longer be null: clients that leave it out fail`);
  else if (!a.nullable && b.nullable)
    push("nullability_widened", "WARN", `${path} may now be null: clients that expect a value may fail`);
}

/** Compares two versions of a service's contract. Changes come sorted: breaking first, then by path. */
export function diffContract(before: Contract, after: Contract): ContractChange[] {
  const out: ContractChange[] = [];
  const sets = byName(after.entitySets);
  for (const a of before.entitySets) {
    const b = sets.get(a.name);
    if (!b) {
      out.push({
        rule: "entity_set_removed",
        severity: "BLOCK",
        path: a.name,
        message: `Entity set ${a.name} is removed`,
      });
      continue;
    }
    const keyA = [...a.key].sort().join(",");
    const keyB = [...b.key].sort().join(",");
    if (keyA !== keyB)
      out.push({
        rule: "key_changed",
        severity: "BLOCK",
        path: a.name,
        message: `${a.name} changes its key from (${a.key.join(", ")}) to (${b.key.join(", ")})`,
        before: a.key.join(", "),
        after: b.key.join(", "),
      });
    const props = byName(b.properties);
    for (const pa of a.properties) {
      const pb = props.get(pa.name);
      const path = `${a.name}.${pa.name}`;
      if (!pb)
        out.push({
          rule: "property_removed",
          severity: "BLOCK",
          path,
          message: `${path} is removed`,
          before: describe(pa),
        });
      else compareProperty(path, pa, pb, out);
    }
    const old = byName(a.properties);
    for (const pb of b.properties) {
      if (old.has(pb.name)) continue;
      const path = `${b.name}.${pb.name}`;
      if (b.key.includes(pb.name)) continue; // reported as key_changed
      out.push(
        pb.nullable
          ? {
              rule: "property_added",
              severity: "INFO",
              path,
              message: `${path} is added`,
              after: describe(pb),
            }
          : {
              rule: "required_property_added",
              severity: "WARN",
              path,
              message: `${path} is added and may not be null: clients that create ${b.name} without it fail`,
              after: describe(pb),
            },
      );
    }
    for (const [nav, target] of Object.entries(a.navigation)) {
      const path = `${a.name}.${nav}`;
      const now = b.navigation[nav];
      if (now === undefined)
        out.push({
          rule: "navigation_removed",
          severity: "BLOCK",
          path,
          message: `Navigation ${path} is removed`,
        });
      else if (now !== target)
        out.push({
          rule: "navigation_retargeted",
          severity: "BLOCK",
          path,
          message: `Navigation ${path} now leads to ${now} instead of ${target}`,
          before: target,
          after: now,
        });
    }
    for (const nav of Object.keys(b.navigation))
      if (!(nav in a.navigation))
        out.push({
          rule: "navigation_added",
          severity: "INFO",
          path: `${b.name}.${nav}`,
          message: `Navigation ${b.name}.${nav} is added`,
        });
  }
  const oldSets = byName(before.entitySets);
  for (const b of after.entitySets)
    if (!oldSets.has(b.name))
      out.push({
        rule: "entity_set_added",
        severity: "INFO",
        path: b.name,
        message: `Entity set ${b.name} is added`,
      });

  const ops = byName(after.operations);
  for (const a of before.operations) {
    const b = ops.get(a.name);
    if (!b) {
      out.push({
        rule: "operation_removed",
        severity: "BLOCK",
        path: a.name,
        message: `Operation ${a.name} is removed`,
      });
      continue;
    }
    if ((a.returnType ?? "") !== (b.returnType ?? ""))
      out.push({
        rule: "operation_changed",
        severity: "BLOCK",
        path: a.name,
        message: `Operation ${a.name} now returns ${b.returnType ?? "nothing"} instead of ${a.returnType ?? "nothing"}`,
        before: a.returnType ?? "void",
        after: b.returnType ?? "void",
      });
    const params = byName(b.parameters);
    for (const pa of a.parameters) {
      const pb = params.get(pa.name);
      const path = `${a.name}(${pa.name})`;
      if (!pb) {
        out.push({
          rule: "parameter_removed",
          severity: "BLOCK",
          path,
          message: `Parameter ${pa.name} of ${a.name} is removed: callers that send it fail`,
          before: describe(pa),
        });
        continue;
      }
      const changes: ContractChange[] = [];
      compareProperty(path, pa, pb, changes);
      for (const c of changes)
        out.push(
          c.severity === "BLOCK"
            ? { ...c, rule: "parameter_changed", message: c.message.replace(/^(\S+)/, `Parameter $1`) }
            : // A parameter that may now be left out breaks nobody.
              { ...c, severity: "INFO" },
        );
    }
    const oldParams = byName(a.parameters);
    for (const pb of b.parameters) {
      if (oldParams.has(pb.name)) continue;
      const path = `${b.name}(${pb.name})`;
      out.push(
        pb.nullable
          ? {
              rule: "parameter_added",
              severity: "INFO",
              path,
              message: `Optional parameter ${pb.name} is added to ${b.name}`,
              after: describe(pb),
            }
          : {
              rule: "required_parameter_added",
              severity: "BLOCK",
              path,
              message: `Required parameter ${pb.name} is added to ${b.name}: every existing caller fails`,
              after: describe(pb),
            },
      );
    }
  }
  const oldOps = byName(before.operations);
  for (const b of after.operations)
    if (!oldOps.has(b.name))
      out.push({
        rule: "operation_added",
        severity: "INFO",
        path: b.name,
        message: `Operation ${b.name} is added`,
      });

  const rank = { BLOCK: 0, WARN: 1, INFO: 2 } as const;
  return out.sort((x, y) => rank[x.severity] - rank[y.severity] || x.path.localeCompare(y.path));
}

/** The decision a set of contract changes amounts to: the worst severity, PASS when there are none. */
export function contractDecision(changes: readonly ContractChange[]): "PASS" | "WARN" | "BLOCK" {
  if (changes.some((c) => c.severity === "BLOCK")) return "BLOCK";
  if (changes.some((c) => c.severity === "WARN")) return "WARN";
  return "PASS";
}
