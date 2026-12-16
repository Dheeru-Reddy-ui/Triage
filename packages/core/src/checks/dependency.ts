import { candidateKeys, MemberResolver, resolveRef } from "../abap/members";
import type { AbapRef, RefKind } from "../abap/refs";
import { isCodeKey } from "../abap/source";
import type { GateContext } from "../gate/context";
import { applyChange } from "../model/landscape";
import type { Finding } from "../model/types";

/**
 * Check 1, missing_dependency: something the change references (an object, or a method, attribute,
 * constant, type, field, parameter, include, superclass, message class) will not exist in the target
 * after the import. Names the not-yet-imported transport that ships it, when there is one.
 */

const LABEL: Record<RefKind, string> = {
  class: "Class",
  intf: "Interface",
  classOrIntf: "Class or interface",
  type: "Type",
  table: "Table",
  function: "Function module",
  program: "Program",
  include: "Include",
  transaction: "Transaction",
  msgclass: "Message class",
  service: "Service definition",
  binding: "Service binding",
};

const MEMBER_LABEL = {
  method: "method",
  attribute: "attribute or constant",
  type: "type",
  field: "field",
  param: "parameter",
};

/** References worth resolving: customer objects, and SAP objects the landscape models. */
export function isResolvable(ctx: GateContext, ref: AbapRef): boolean {
  if (ref.remote) return false;
  if (ctx.isCustomer(ref.name)) return true;
  return candidateKeys(ref.kind, ref.name).some((k) => ctx.idx.objects.has(k));
}

/** Identity of a missing reference: the object, or the object and the member. */
function refFingerprint(key: string, r: AbapRef, status: "missing_object" | "missing_member"): string {
  return status === "missing_object"
    ? `missing_dependency|${key}|object|${r.name}`
    : `missing_dependency|${key}|member|${r.name}|${r.member ?? ""}`;
}

/** The earliest-exported transport, not yet in the target, that would make the reference resolve. */
export function findShipper(ctx: GateContext, ref: AbapRef): string | undefined {
  let keys = candidateKeys(ref.kind, ref.name);
  if (ref.memberKind === "field") keys = keys.filter((k) => /^(TABL|VIEW|DDLS):/.test(k));
  const carriers = ctx
    .inFlight()
    .filter((t) => t.items.some((i) => i.op === "modify" && keys.includes(i.key)))
    .sort((a, b) => ctx.idx.compareExport(a.id, b.id));
  for (const t of carriers) {
    const state = applyChange(ctx.after, t);
    if (resolveRef(ref, state, new MemberResolver(ctx.idx, state)).status === "ok") return t.id;
  }
  return undefined;
}

function describe(ctx: GateContext, ref: AbapRef, status: "missing_object" | "missing_member"): string {
  const where = `in ${ctx.target.sid} after the import`;
  if (status === "missing_member" && ref.member) {
    const kind = ref.memberKind ? MEMBER_LABEL[ref.memberKind] : "component";
    const side = ref.memberKind === "param" && ref.paramSide ? `${ref.paramSide} ` : "";
    return `${LABEL[ref.kind]} ${ref.name} has no ${side}${kind} ${ref.member} ${where}`;
  }
  return `${LABEL[ref.kind]} ${ref.name} does not exist ${where}`;
}

/** abaplint messages that mean "a referenced thing is missing", with the name they mention. */
const ABAPLINT_REF_PATTERNS: Array<{ re: RegExp; member: boolean }> = [
  { re: /^Method "([^"]+)" not found/i, member: true },
  { re: /^Method (?:importing|exporting|changing) parameter "([^"]+)" does not exist/i, member: true },
  { re: /^Attribute or constant "([^"]+)" not found/i, member: true },
  { re: /^Component "([^"]+)" not found/i, member: true },
  { re: /checkFields, field ([\w/]+) not found/i, member: true },
  { re: /^Class ([\w/]+) not found/i, member: false },
  { re: /^Interface ([\w/]+) not found/i, member: false },
  { re: /^Database table or view "?([\w/]+)"? not found/i, member: false },
  { re: /contains unknown: ([\w/]+)(?:[=~-][\w/]+)? not found/i, member: false },
  { re: /^([\w/]+) not found, lookup/i, member: false },
  { re: /^Type "?([\w/]+)"? not found/i, member: false },
  { re: /^Include ([\w/]+) not found/i, member: false },
  { re: /^Superclass "?([\w/]+)"? not found/i, member: false },
];

/** The name an abaplint message says is missing, and whether it names a member (method, field, ...). */
export function abaplintMissingName(message: string): { name: string; member: boolean } | undefined {
  for (const { re, member } of ABAPLINT_REF_PATTERNS) {
    const name = re.exec(message)?.[1]?.toUpperCase();
    if (name) return { name, member };
  }
  return undefined;
}

export function missingDependency(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  const after = ctx.members("after");
  const before = ctx.members("before");

  for (const item of ctx.change.items) {
    if (item.op !== "modify") continue;
    const key = item.key;
    const ver = ctx.changeVersion(key);
    if (!ver || ver.deleted) continue;

    // Problems the target's current version already has are pre-existing.
    const oldMissing = new Set<string>();
    const oldVer = ctx.version(key, "before");
    if (oldVer) {
      for (const r of ctx.refsOf(key, oldVer)) {
        if (!isResolvable(ctx, r)) continue;
        const res = resolveRef(r, ctx.before, before);
        if (res.status !== "ok") oldMissing.add(refFingerprint(key, r, res.status));
      }
    }

    const seen = new Set<string>();
    const covered: Array<{ line: number | undefined; name: string }> = [];
    const refs = ctx.refsOf(key, ver).filter((r) => isResolvable(ctx, r));
    // A missing object is reported where it is named; member accesses on it add nothing.
    const namedPlainly = new Set(refs.filter((r) => !r.member).map((r) => r.name));
    const missingObjects = new Set<string>();
    for (const r of refs) {
      const res = resolveRef(r, ctx.after, after);
      if (res.status === "ok") continue;
      if (res.status === "missing_object" && r.member) {
        if (namedPlainly.has(r.name) || missingObjects.has(r.name)) continue;
      }
      if (res.status === "missing_object") missingObjects.add(r.name);
      const fp = refFingerprint(key, r, res.status);
      const dedupe = `${fp}|${r.line}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      const line = r.line > 0 ? r.line : undefined;
      covered.push({ line, name: r.name }, ...(r.member ? [{ line, name: r.member }] : []));
      const shipper = findShipper(ctx, r);
      const message = shipper
        ? `${describe(ctx, r, res.status)}; it ships with ${shipper}, which is not imported yet`
        : describe(ctx, r, res.status);
      out.push(
        ctx.finding({
          check: "missing_dependency",
          severity: "BLOCK",
          object: key,
          line,
          ref: shipper,
          message,
          fingerprint: fp,
          preExisting: oldMissing.has(fp),
        }),
      );
    }

    // References only the type-aware syntax check can see (e.g. calls on a factory's result).
    if (!isCodeKey(key)) continue;
    const beforeFps = new Set(ctx.abapIssues("before").map((i) => i.fingerprint));
    for (const issue of ctx.abapIssues("after")) {
      if (issue.key !== key || beforeFps.has(issue.fingerprint)) continue;
      const hit = abaplintMissingName(issue.message);
      if (!hit) continue;
      const { name, member } = hit;
      // An object the check above already reported missing: its other uses add nothing.
      if (!member && missingObjects.has(name)) continue;
      if (covered.some((c) => c.name === name && (c.line === undefined || c.line === issue.row))) continue;
      if (!member && !ctx.isCustomer(name)) continue;
      covered.push({ line: issue.row, name });
      const shipper = shipperByName(ctx, key, name, member);
      out.push(
        ctx.finding({
          check: "missing_dependency",
          severity: "BLOCK",
          object: key,
          line: issue.row,
          ref: shipper,
          message: `${name} is not defined in ${ctx.target.sid} after the import (${issue.message})${shipper ? `; it ships with ${shipper}, which is not imported yet` : ""}`,
          fingerprint: `missing_dependency|${key}|abaplint|${name}`,
        }),
      );
    }
  }
  return out;
}

/** For names abaplint reports: a not-yet-imported transport that defines an object or member of that name. */
function shipperByName(ctx: GateContext, key: string, name: string, member: boolean): string | undefined {
  const owners = new Set<string>();
  if (member) {
    for (const r of ctx.refsOf(key, ctx.changeVersion(key)))
      for (const k of candidateKeys(r.kind, r.name)) owners.add(k);
  }
  const carriers = ctx.inFlight().sort((a, b) => ctx.idx.compareExport(a.id, b.id));
  for (const t of carriers) {
    for (const i of t.items) {
      if (i.op !== "modify") continue;
      if (!member && i.key.slice(5).toUpperCase() === name) return t.id;
      if (member && owners.has(i.key)) {
        const state = applyChange(ctx.after, t);
        if (new MemberResolver(ctx.idx, state).members(i.key)?.names.has(name)) return t.id;
      }
    }
  }
  return undefined;
}
