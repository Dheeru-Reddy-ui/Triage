/**
 * The iFlow semantic diff (plan P11, M6): what changed between two versions of an iFlow, in the
 * terms an integration developer reviews — adapters and their endpoints, steps, mappings, scripts and
 * other resources (by content), references to security material, externalized parameters and the
 * flow's own settings. Layout, ids that only the modeler sees and property order are ignored.
 */
import type { IflowModel } from "./model";

export type IflowChangeKind =
  "adapter" | "endpoint" | "step" | "mapping" | "script" | "resource" | "security" | "parameter" | "setting";

export interface IflowChange {
  kind: IflowChangeKind;
  change: "added" | "removed" | "changed";
  /** `adapter:Receiver_HTTP`, `step:CallActivity_3`, `script:script/pricing.groovy`, `param:ReceiverURL`. */
  ref: string;
  message: string;
  before?: string | undefined;
  after?: string | undefined;
}

/** Properties that only describe the modeler's view, not behavior. */
const COSMETIC =
  /^(componentNS|cmdVariantUri|ComponentNS|ComponentSWCVName|ComponentSWCVId|Description|description|Vendor|MessageProtocolVersion|TransportProtocolVersion)$/;

function propertyChanges(
  a: Record<string, string>,
  b: Record<string, string>,
): Array<[string, string | undefined, string | undefined]> {
  const out: Array<[string, string | undefined, string | undefined]> = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (COSMETIC.test(k)) continue;
    if ((a[k] ?? "") !== (b[k] ?? "")) out.push([k, a[k], b[k]]);
  }
  return out.sort(([x], [y]) => x.localeCompare(y));
}

const ENDPOINT =
  /^(address|Address|url|URL|host|Host|urlPath|endpoint|server|hostname|serviceUrl|httpAddressWithoutQuery)$/;

export function diffIflow(before: IflowModel, after: IflowModel): IflowChange[] {
  const out: IflowChange[] = [];
  const adapters = new Map(before.adapters.map((a) => [a.id, a]));
  for (const b of after.adapters) {
    const a = adapters.get(b.id);
    const label = `${b.type} ${b.direction} ${b.participant || b.name}`;
    if (!a) {
      out.push({ kind: "adapter", change: "added", ref: `adapter:${b.id}`, message: `${label} is added` });
      continue;
    }
    for (const [k, x, y] of propertyChanges(a.properties, b.properties))
      out.push({
        kind: ENDPOINT.test(k) ? "endpoint" : "adapter",
        change: "changed",
        ref: `adapter:${b.id}`,
        message: ENDPOINT.test(k) ? `${label} now points to ${y ?? "nothing"}` : `${label}: ${k} changes`,
        before: x,
        after: y,
      });
    if (a.type !== b.type)
      out.push({
        kind: "adapter",
        change: "changed",
        ref: `adapter:${b.id}`,
        message: `Adapter type changes from ${a.type} to ${b.type}`,
        before: a.type,
        after: b.type,
      });
  }
  for (const a of before.adapters)
    if (!after.adapters.some((b) => b.id === a.id))
      out.push({
        kind: "adapter",
        change: "removed",
        ref: `adapter:${a.id}`,
        message: `${a.type} ${a.direction} ${a.participant || a.name} is removed`,
      });

  const steps = new Map(before.steps.map((s) => [s.id, s]));
  for (const b of after.steps) {
    const a = steps.get(b.id);
    const label = `${b.activityType ?? b.element} ${b.name || b.id}`;
    if (!a) {
      out.push({
        kind: "step",
        change: "added",
        ref: `step:${b.id}`,
        message: `${label} is added to ${b.process}`,
      });
      continue;
    }
    const changes = propertyChanges(a.properties, b.properties);
    if (a.name !== b.name) changes.unshift(["name", a.name, b.name]);
    if (JSON.stringify(a.loop ?? null) !== JSON.stringify(b.loop ?? null))
      changes.push(["loop", JSON.stringify(a.loop ?? null), JSON.stringify(b.loop ?? null)]);
    for (const [k, x, y] of changes)
      out.push({
        kind: "step",
        change: "changed",
        ref: `step:${b.id}`,
        message: `${label}: ${k} changes`,
        before: x,
        after: y,
      });
  }
  for (const a of before.steps)
    if (!after.steps.some((b) => b.id === a.id))
      out.push({
        kind: "step",
        change: "removed",
        ref: `step:${a.id}`,
        message: `${a.activityType ?? a.element} ${a.name || a.id} is removed from ${a.process}`,
      });

  const files = (m: IflowModel, kind: "mapping" | "script" | "resource") =>
    kind === "script" ? m.scripts.map((s) => s.path) : kind === "mapping" ? m.mappings : m.resources;
  const content = (m: IflowModel, path: string) =>
    m.hashes?.[path] ?? m.scripts.find((s) => s.path === path)?.source;
  for (const kind of ["mapping", "script", "resource"] as const) {
    const was = new Set(files(before, kind));
    const now = new Set(files(after, kind));
    for (const p of now)
      if (!was.has(p)) out.push({ kind, change: "added", ref: `${kind}:${p}`, message: `${p} is added` });
      else {
        const x = content(before, p);
        const y = content(after, p);
        if (x !== undefined && y !== undefined && x !== y)
          out.push({ kind, change: "changed", ref: `${kind}:${p}`, message: `${p} changes` });
      }
    for (const p of was)
      if (!now.has(p)) out.push({ kind, change: "removed", ref: `${kind}:${p}`, message: `${p} is removed` });
  }

  const sec = (m: IflowModel) => new Map(m.securityRefs.map((r) => [`${r.where}|${r.key}`, r.name]));
  const sa = sec(before);
  const sb = sec(after);
  for (const [k, name] of sb) {
    const [where, key] = k.split("|") as [string, string];
    const old = sa.get(k);
    if (old === undefined)
      out.push({
        kind: "security",
        change: "added",
        ref: `${where}`,
        message: `${key} now references ${name}`,
        after: name,
      });
    else if (old !== name)
      out.push({
        kind: "security",
        change: "changed",
        ref: `${where}`,
        message: `${key} now references ${name} instead of ${old}`,
        before: old,
        after: name,
      });
  }
  for (const [k, name] of sa)
    if (!sb.has(k)) {
      const [where, key] = k.split("|") as [string, string];
      out.push({
        kind: "security",
        change: "removed",
        ref: `${where}`,
        message: `${key} no longer references ${name}`,
        before: name,
      });
    }

  for (const p of after.parameterRefs)
    if (!before.parameterRefs.includes(p))
      out.push({
        kind: "parameter",
        change: "added",
        ref: `param:${p}`,
        message: `{{${p}}} is a new externalized parameter`,
        after: after.parameters[p],
      });
  for (const p of before.parameterRefs)
    if (!after.parameterRefs.includes(p))
      out.push({
        kind: "parameter",
        change: "removed",
        ref: `param:${p}`,
        message: `{{${p}}} is no longer used`,
      });
  for (const p of after.parameterRefs)
    if (before.parameterRefs.includes(p) && (before.parameters[p] ?? "") !== (after.parameters[p] ?? ""))
      out.push({
        kind: "parameter",
        change: "changed",
        ref: `param:${p}`,
        message: `The archive's value of {{${p}}} changes`,
        before: before.parameters[p],
        after: after.parameters[p],
      });

  for (const [k, x, y] of propertyChanges(before.properties, after.properties))
    out.push({
      kind: "setting",
      change: "changed",
      ref: "iflow",
      message: `Flow setting ${k} changes`,
      before: x,
      after: y,
    });
  return out;
}
