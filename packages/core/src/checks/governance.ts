import type { GateContext } from "../gate/context";
import { expandOwners, matchPattern } from "../model/config";
import { objectName, objectType } from "../model/landscape";
import type { Finding, ObjectType } from "../model/types";

/** Checks 6, 7, 9, 12 and 14: release levels, protected objects, ticket, tasks, template ownership. */

/** "758 SP02" -> { release: 758, sp: 2 }. */
export function parseLevel(level: string | undefined): { release: number; sp: number } | undefined {
  const m = /^(\d{3,4})(?: SP(\d+))?$/.exec((level ?? "").trim());
  if (!m) return undefined;
  return { release: Number(m[1]), sp: Number(m[2] ?? 0) };
}

/** Check 6: source component levels against the target's. */
export function componentLevel(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  for (const [comp, level] of Object.entries(ctx.change.sourceComponents ?? {})) {
    const src = parseLevel(level);
    const tgtLevel = ctx.target.components[comp];
    const tgt = parseLevel(tgtLevel);
    if (!src) continue;
    if (!tgt) {
      out.push(
        ctx.finding({
          check: "component_level",
          severity: "BLOCK",
          message: `${comp} ${level} was recorded at export, but ${ctx.target.sid} has no ${comp}`,
          fingerprint: `component_level|${comp}`,
        }),
      );
    } else if (src.release !== tgt.release) {
      out.push(
        ctx.finding({
          check: "component_level",
          severity: "BLOCK",
          message: `Exported from ${comp} release ${src.release}; ${ctx.target.sid} runs release ${tgt.release}`,
          fingerprint: `component_level|${comp}`,
        }),
      );
    } else if (src.sp > tgt.sp) {
      out.push(
        ctx.finding({
          check: "component_level",
          severity: "WARN",
          message: `Exported from ${comp} ${level}; ${ctx.target.sid} is on the lower ${tgtLevel}`,
          fingerprint: `component_level|${comp}`,
        }),
      );
    }
  }
  return out;
}

/** Non-ABAP payloads (CPI, BTP) are governed by module checks, not by check 7. */
const NON_ABAP: ReadonlySet<ObjectType> = new Set(["IFLW", "VALM", "MTAR", "EDMX"]);

/** Check 7: SAP standard objects, configured critical objects, critical customizing tables. */
export function criticalObject(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  const modKey = ctx.change.attributes.modificationKey;
  for (const item of ctx.change.items) {
    const type = objectType(item.key);
    const name = objectName(item.key);
    if (NON_ABAP.has(type) || name.startsWith("$")) continue;
    const verb = item.op === "delete" ? "deleted" : "modified";
    if (!ctx.isCustomer(name)) {
      out.push(
        ctx.finding({
          check: "critical_object",
          severity: modKey ? "WARN" : ctx.sev("BLOCK", "WARN"),
          object: item.key,
          message: modKey
            ? `SAP standard object ${item.key} is ${verb} with modification key ${modKey}`
            : `SAP standard object ${item.key} is ${verb} without a registered modification key`,
          fingerprint: `critical_object|${item.key}`,
        }),
      );
      continue;
    }
    const rule = ctx.cfg.criticalObjects.find(
      (c) => matchPattern(c.pattern, item.key) || matchPattern(c.pattern, name),
    );
    if (rule && rule.severity !== "INFO") {
      out.push(
        ctx.finding({
          check: "critical_object",
          severity: rule.severity,
          object: item.key,
          message: `${item.key} is a critical object (${rule.pattern}) and is ${verb}`,
          fingerprint: `critical_object|${item.key}`,
        }),
      );
    }
  }
  for (const c of ctx.change.customizing) {
    const table = c.table.toUpperCase();
    if (!ctx.cfg.criticalTables.has(table)) continue;
    out.push(
      ctx.finding({
        check: "critical_object",
        severity: "WARN",
        object: `TABL:${table}`,
        message: `Customizing in critical table ${table} (key ${c.key})`,
        fingerprint: `critical_object|TABL:${table}|${c.key}`,
      }),
    );
  }
  return out;
}

/** Check 9: ticket reference and description. */
export function ticketPolicy(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  const ticket = ctx.change.ticket?.trim();
  if (!ticket) {
    out.push(
      ctx.finding({
        check: "ticket_policy",
        severity: ctx.sev("BLOCK", "WARN"),
        message: "No ticket reference",
        fingerprint: "ticket_policy|ticket",
      }),
    );
  } else if (!ctx.cfg.ticketPattern.test(ticket)) {
    out.push(
      ctx.finding({
        check: "ticket_policy",
        severity: ctx.sev("BLOCK", "WARN"),
        message: `Ticket "${ticket}" does not match the required pattern ${ctx.cfg.ticketPattern.source}`,
        fingerprint: "ticket_policy|ticket",
      }),
    );
  }
  const desc = ctx.change.description.trim();
  if (desc.length < ctx.cfg.minDescriptionLength) {
    out.push(
      ctx.finding({
        check: "ticket_policy",
        severity: "WARN",
        message: `Description is ${desc.length} characters; the minimum is ${ctx.cfg.minDescriptionLength}`,
        fingerprint: "ticket_policy|description",
      }),
    );
  }
  return out;
}

/** Check 12: the transport and all its tasks must be released. */
export function incompleteTasks(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  if (ctx.change.status !== "released") {
    out.push(
      ctx.finding({
        check: "incomplete_tasks",
        severity: "BLOCK",
        message: `${ctx.change.id} is not released`,
        fingerprint: "incomplete_tasks|transport",
      }),
    );
  }
  for (const t of ctx.change.tasks) {
    if (t.status === "released") continue;
    out.push(
      ctx.finding({
        check: "incomplete_tasks",
        severity: "BLOCK",
        ref: t.id,
        message: `Task ${t.id} (${t.owner}) is not released`,
        fingerprint: `incomplete_tasks|task|${t.id}`,
      }),
    );
  }
  return out;
}

/** Check 14: objects in protected (global template) packages need an owner as author. */
export function templateProtection(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  const author = ctx.change.author.toUpperCase();
  for (const item of ctx.change.items) {
    const pkg = ctx.idx.packageOf(item.key);
    if (!pkg) continue;
    for (const rule of ctx.cfg.protectedPackages) {
      if (!matchPattern(rule.pattern, pkg)) continue;
      const owners = expandOwners(rule.owners, ctx.cfg.teams);
      if (owners.has(author)) continue;
      out.push(
        ctx.finding({
          check: "template_protection",
          severity: "BLOCK",
          object: item.key,
          message: `${item.key} is in protected template package ${pkg}; ${ctx.change.author} is not one of its owners (${rule.owners.join(", ")})`,
          fingerprint: `template_protection|${item.key}`,
        }),
      );
      break;
    }
  }
  return out;
}
