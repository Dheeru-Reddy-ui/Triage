/**
 * The MTA diff (plan P11, M6): what a new MTA version changes against the one deployed in the
 * target — modules, the resources they bind, each resource's service and plan, and the XSUAA scopes,
 * role templates and role collections — and what the new descriptor gets wrong on its own.
 *
 * BLOCK: a version lower than the deployed one (the deployer's default version rule, SAME_HIGHER,
 * rejects it); a `requires` that nothing defines or provides; a resource's service offering changed
 * (an instance can't change its service); a scope or role template removed while a role template or
 * collection still references it (XSUAA rejects the update). WARN: the same version with different
 * content; a module or resource removed, a module's type changed, a binding dropped, a plan changed,
 * a scope or role template removed, the xsappname changed. INFO: additions.
 */
import type { MtaModel, MtaResource } from "./model";

export type MtaSeverity = "BLOCK" | "WARN" | "INFO";

export type MtaRule =
  | "version_lower"
  | "version_same"
  | "requirement_unresolved"
  | "module_removed"
  | "module_added"
  | "module_type_changed"
  | "binding_removed"
  | "binding_added"
  | "resource_removed"
  | "resource_added"
  | "service_changed"
  | "service_plan_changed"
  | "xsappname_changed"
  | "scope_removed"
  | "scope_added"
  | "role_template_removed"
  | "role_template_added"
  | "role_collection_removed"
  | "role_collection_added";

export interface MtaChange {
  rule: MtaRule;
  severity: MtaSeverity;
  /** `modules/sflight-srv`, `resources/sflight-uaa/scopes/$XSAPPNAME.admin`, … */
  path: string;
  message: string;
  before?: string | undefined;
  after?: string | undefined;
}

/** An XSUAA instance's security configuration: inline `config`, over the `path` file's content. */
export interface XsSecurity {
  xsappname?: string | undefined;
  scopes: string[];
  roleTemplates: Array<{ name: string; scopes: string[] }>;
  roleCollections: Array<{ name: string; roleTemplates: string[] }>;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

export const serviceOf = (r: MtaResource) => str(r.parameters.service) || undefined;
export const planOf = (r: MtaResource) => str(r.parameters["service-plan"]) || undefined;

/** The XSUAA configuration of a resource, or undefined when it isn't an XSUAA instance. */
export function xsSecurityOf(r: MtaResource, files: Record<string, string> = {}): XsSecurity | undefined {
  if (serviceOf(r) !== "xsuaa") return undefined;
  const path = str(r.parameters.path).replace(/^\.\//, "");
  let file: Obj = {};
  const text = path ? (files[path] ?? files[`./${path}`]) : undefined;
  if (text) {
    try {
      file = obj(JSON.parse(text));
    } catch {
      file = {};
    }
  }
  const config = { ...file, ...obj(r.parameters.config) };
  return {
    xsappname: str(config.xsappname) || undefined,
    scopes: arr(config.scopes)
      .map((s) => str(s.name))
      .filter(Boolean),
    roleTemplates: arr(config["role-templates"]).map((t) => ({
      name: str(t.name),
      scopes: strs(t["scope-references"]),
    })),
    roleCollections: arr(config["role-collections"]).map((c) => ({
      name: str(c.name),
      roleTemplates: strs(c["role-template-references"]),
    })),
  };
}

/** Semantic version order; a pre-release sorts below its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.trim().split("-", 2) as [string, string | undefined];
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let k = 0; k < Math.max(x.nums.length, y.nums.length); k++) {
    const d = (x.nums[k] ?? 0) - (y.nums[k] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** Problems of one descriptor on its own: every `requires` must name a resource or a provided dependency. */
export function checkMta(m: MtaModel): MtaChange[] {
  const out: MtaChange[] = [];
  const defined = new Set([
    ...m.resources.map((r) => r.name),
    ...m.modules.flatMap((x) => x.provides.map((p) => p.name)),
  ]);
  const check = (owner: string, names: string[]) => {
    for (const n of names)
      if (!defined.has(n))
        out.push({
          rule: "requirement_unresolved",
          severity: "BLOCK",
          path: `${owner}/requires/${n}`,
          message: `${owner} requires ${n}, which no resource defines and no module provides: the deploy fails`,
        });
  };
  for (const x of m.modules)
    check(
      `modules/${x.name}`,
      x.requires.map((d) => d.name),
    );
  for (const r of m.resources)
    check(
      `resources/${r.name}`,
      r.requires.map((d) => d.name),
    );
  return out;
}

const byName = <T extends { name: string }>(xs: readonly T[]) => new Map(xs.map((x) => [x.name, x]));

/** A value with its object keys sorted and undefined members left out, so equal content prints the same. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => [k, canonical(x)]),
  );
}

/** The two descriptors say the same apart from their version: paths, parameters and build settings too. */
const sameDescriptor = (a: MtaModel, b: MtaModel) =>
  JSON.stringify(canonical({ ...a, version: "" })) === JSON.stringify(canonical({ ...b, version: "" }));

function diffSecurity(path: string, a: XsSecurity, b: XsSecurity, out: MtaChange[]): void {
  if (a.xsappname && b.xsappname && a.xsappname !== b.xsappname)
    out.push({
      rule: "xsappname_changed",
      severity: "WARN",
      path: `${path}/xsappname`,
      message: `The xsappname changes from ${a.xsappname} to ${b.xsappname}: tokens and assigned role collections stop matching`,
      before: a.xsappname,
      after: b.xsappname,
    });
  const referenced = new Set(b.roleTemplates.flatMap((t) => t.scopes));
  for (const s of a.scopes)
    if (!b.scopes.includes(s)) {
      const still = referenced.has(s);
      out.push({
        rule: "scope_removed",
        severity: still ? "BLOCK" : "WARN",
        path: `${path}/scopes/${s}`,
        message: still
          ? `Scope ${s} is removed, but a role template still references it: XSUAA rejects the update`
          : `Scope ${s} is removed: users whose role collections grant it lose that authorization`,
      });
    }
  for (const s of b.scopes)
    if (!a.scopes.includes(s))
      out.push({
        rule: "scope_added",
        severity: "INFO",
        path: `${path}/scopes/${s}`,
        message: `Scope ${s} is added`,
      });
  const templates = new Set(b.roleTemplates.map((t) => t.name));
  const inCollections = new Set(
    b.roleCollections.flatMap((c) => c.roleTemplates.map((t) => t.replace(/^\$XSAPPNAME\./, ""))),
  );
  for (const t of a.roleTemplates)
    if (!templates.has(t.name)) {
      const still = inCollections.has(t.name);
      out.push({
        rule: "role_template_removed",
        severity: still ? "BLOCK" : "WARN",
        path: `${path}/role-templates/${t.name}`,
        message: still
          ? `Role template ${t.name} is removed, but a role collection still references it: XSUAA rejects the update`
          : `Role template ${t.name} is removed: roles built from it disappear`,
      });
    }
  for (const t of b.roleTemplates)
    if (!a.roleTemplates.some((x) => x.name === t.name))
      out.push({
        rule: "role_template_added",
        severity: "INFO",
        path: `${path}/role-templates/${t.name}`,
        message: `Role template ${t.name} is added`,
      });
  const collections = new Set(b.roleCollections.map((c) => c.name));
  for (const c of a.roleCollections)
    if (!collections.has(c.name))
      out.push({
        rule: "role_collection_removed",
        severity: "WARN",
        path: `${path}/role-collections/${c.name}`,
        message: `Role collection ${c.name} is removed: users assigned to it lose its roles`,
      });
  for (const c of b.roleCollections)
    if (!a.roleCollections.some((x) => x.name === c.name))
      out.push({
        rule: "role_collection_added",
        severity: "INFO",
        path: `${path}/role-collections/${c.name}`,
        message: `Role collection ${c.name} is added`,
      });
}

export interface MtaDiffOptions {
  /** Files the descriptor references (`xs-security.json`), by path, for each version. */
  beforeFiles?: Record<string, string> | undefined;
  afterFiles?: Record<string, string> | undefined;
}

/**
 * Compares the MTA deployed in the target (`before`, undefined for a first deploy) with the new one.
 * Changes come sorted: breaking first, then by path.
 */
export function diffMta(
  before: MtaModel | undefined,
  after: MtaModel,
  opts: MtaDiffOptions = {},
): MtaChange[] {
  const out = checkMta(after);
  if (before) {
    const order = compareVersions(after.version, before.version);
    if (order < 0)
      out.push({
        rule: "version_lower",
        severity: "BLOCK",
        path: "version",
        message: `Version ${after.version} is lower than the deployed ${before.version}: the deployer's default version rule (SAME_HIGHER) rejects it`,
        before: before.version,
        after: after.version,
      });
    const mods = byName(after.modules);
    for (const a of before.modules) {
      const b = mods.get(a.name);
      const path = `modules/${a.name}`;
      if (!b) {
        out.push({
          rule: "module_removed",
          severity: "WARN",
          path,
          message: `Module ${a.name} is removed: the deploy undeploys its app`,
        });
        continue;
      }
      if (a.type !== b.type)
        out.push({
          rule: "module_type_changed",
          severity: "WARN",
          path,
          message: `Module ${a.name} changes type from ${a.type} to ${b.type}`,
          before: a.type,
          after: b.type,
        });
      const now = new Set(b.requires.map((d) => d.name));
      for (const d of a.requires)
        if (!now.has(d.name))
          out.push({
            rule: "binding_removed",
            severity: "WARN",
            path: `${path}/requires/${d.name}`,
            message: `Module ${a.name} no longer requires ${d.name}: its binding and the credentials it brings are gone`,
          });
      const was = new Set(a.requires.map((d) => d.name));
      for (const d of b.requires)
        if (!was.has(d.name))
          out.push({
            rule: "binding_added",
            severity: "INFO",
            path: `${path}/requires/${d.name}`,
            message: `Module ${a.name} now requires ${d.name}`,
          });
    }
    for (const b of after.modules)
      if (!before.modules.some((x) => x.name === b.name))
        out.push({
          rule: "module_added",
          severity: "INFO",
          path: `modules/${b.name}`,
          message: `Module ${b.name} (${b.type}) is added`,
        });

    const res = byName(after.resources);
    for (const a of before.resources) {
      const b = res.get(a.name);
      const path = `resources/${a.name}`;
      if (!b) {
        out.push({
          rule: "resource_removed",
          severity: "WARN",
          path,
          message: `Resource ${a.name} is removed: its service instance is orphaned, or deleted with its data when the deploy runs with --delete-services`,
        });
        continue;
      }
      const sa = serviceOf(a);
      const sb = serviceOf(b);
      if (sa && sb && sa !== sb)
        out.push({
          rule: "service_changed",
          severity: "BLOCK",
          path: `${path}/service`,
          message: `Resource ${a.name} changes its service from ${sa} to ${sb}: an existing instance can't change its service, so the deploy fails`,
          before: sa,
          after: sb,
        });
      const pa = planOf(a);
      const pb = planOf(b);
      if (pa && pb && pa !== pb && sa === sb)
        out.push({
          rule: "service_plan_changed",
          severity: "WARN",
          path: `${path}/service-plan`,
          message: `Resource ${a.name} (${sb}) changes plan from ${pa} to ${pb}: the deployer updates the instance in place, which only works if the service allows that plan change`,
          before: pa,
          after: pb,
        });
      const xa = xsSecurityOf(a, opts.beforeFiles);
      const xb = xsSecurityOf(b, opts.afterFiles);
      if (xa && xb) diffSecurity(path, xa, xb, out);
    }
    for (const b of after.resources)
      if (!before.resources.some((x) => x.name === b.name))
        out.push({
          rule: "resource_added",
          severity: "INFO",
          path: `resources/${b.name}`,
          message: `Resource ${b.name} is added${serviceOf(b) ? ` (${serviceOf(b)} ${planOf(b) ?? ""})`.trimEnd() : ""}`,
        });
    if (order === 0 && (out.length > 0 || !sameDescriptor(before, after)))
      out.push({
        rule: "version_same",
        severity: "WARN",
        path: "version",
        message: `Version ${after.version} is already deployed with different content: history and rollback can't tell the two apart`,
        before: before.version,
        after: after.version,
      });
  }
  const rank = { BLOCK: 0, WARN: 1, INFO: 2 } as const;
  return out.sort((x, y) => rank[x.severity] - rank[y.severity] || x.path.localeCompare(y.path));
}
