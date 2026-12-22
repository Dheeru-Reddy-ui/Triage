import type { GateContext } from "../gate/context";
import { objectName, objectType } from "../model/landscape";
import type { DdicDef, DdicField, Finding, Severity } from "../model/types";

/**
 * Check 5, ddic_consistency: DDIC changes that break code or lose data.
 *  BLOCK  field removed or renamed while code still uses it; length or decimals reduced; key fields
 *         changed on a table with data; a field's type changed incompatibly on a table with data
 *  WARN   an unused field removed from a table with data
 *  INFO   fields added, lengths increased
 */

type Table = Extract<DdicDef, { kind: "table" }>;

/** Built-in type changes that keep existing data valid. */
const SAFE_WIDENING = new Set([
  "NUMC>CHAR",
  "INT1>INT2",
  "INT1>INT4",
  "INT1>INT8",
  "INT2>INT4",
  "INT2>INT8",
  "INT4>INT8",
  "CHAR>SSTR",
  "CHAR>STRG",
  "SSTR>STRG",
  "DATS>CHAR",
  "TIMS>CHAR",
]);

interface Resolved {
  type?: string | undefined;
  length?: number | undefined;
  decimals?: number | undefined;
}

function resolveField(ctx: GateContext, f: DdicField, state: "before" | "after"): Resolved {
  if (!f.rollname) return { type: f.type?.toUpperCase(), length: f.length, decimals: f.decimals };
  const dtel = ctx.version(`DTEL:${f.rollname.toUpperCase()}`, state)?.ddic;
  if (dtel?.kind !== "dataElement")
    return { type: f.type?.toUpperCase(), length: f.length, decimals: f.decimals };
  if (dtel.domain) {
    const doma = ctx.version(`DOMA:${dtel.domain.toUpperCase()}`, state)?.ddic;
    if (doma?.kind === "domain")
      return { type: doma.type.toUpperCase(), length: doma.length, decimals: doma.decimals };
  }
  return { type: dtel.type?.toUpperCase(), length: dtel.length, decimals: dtel.decimals };
}

function incompatible(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b || a === b) return false;
  return !SAFE_WIDENING.has(`${a}>${b}`);
}

/** Code active in the target after the import that uses table.field. */
export function fieldUses(
  ctx: GateContext,
  table: string,
  field: string,
): Array<{ from: string; line?: number | undefined }> {
  const out: Array<{ from: string; line?: number | undefined }> = [];
  const seen = new Set<string>();
  const add = (from: string, line: number | undefined) => {
    const k = `${from}|${line ?? 0}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ from, line });
  };
  for (const [key, v] of ctx.after) {
    const facts = ctx.facts(key, ctx.idx.version(key, v));
    if (!facts) continue;
    for (const u of facts.structFieldUses) if (u.type === table && u.field === field) add(key, u.line);
    for (const d of facts.dbFieldUses)
      if (d.table === table && d.fields.has(field)) add(key, d.rows?.get(field) ?? d.line);
    for (const r of facts.refs)
      if (r.kind === "type" && r.name === table && r.member === field) add(key, r.line);
  }
  return out;
}

export function ddicConsistency(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  const push = (
    key: string,
    severity: Severity,
    message: string,
    tag: string,
    extra: { line?: number; ref?: string } = {},
  ) =>
    out.push(
      ctx.finding({
        check: "ddic_consistency",
        severity,
        object: key,
        message,
        fingerprint: `ddic_consistency|${key}|${tag}`,
        ...extra,
      }),
    );

  // A domain or data element can invalidate a populated table even if the
  // table itself isn't in the transport. Compare resolved types in both states.
  const changed = new Set(ctx.change.items.map((item) => item.key));
  if (ctx.change.items.some((item) => /^(DOMA|DTEL):/.test(item.key))) {
    for (const key of ctx.before.keys()) {
      if (!key.startsWith("TABL:") || changed.has(key)) continue;
      const table = ctx.version(key, "before")?.ddic;
      if (table?.kind !== "table" || table.tabclass === "INTTAB" || !(table.rows && table.rows > 0)) continue;
      for (const field of table.fields) {
        if (!field.rollname) continue;
        const before = resolveField(ctx, field, "before");
        const after = resolveField(ctx, field, "after");
        if (incompatible(before.type, after.type))
          push(
            key,
            "BLOCK",
            `Field ${objectName(key)}-${field.name} changes type from ${before.type} to ${after.type} through ${field.rollname} on a populated table`,
            "indirect-type|" + field.name.toUpperCase(),
            { ref: "DTEL:" + field.rollname.toUpperCase() },
          );
      }
    }
  }

  for (const item of ctx.change.items) {
    if (item.op !== "modify") continue;
    const key = item.key;
    const type = objectType(key);
    const name = objectName(key).toUpperCase();
    const oldDef = ctx.version(key, "before")?.ddic;
    const newDef = ctx.changeVersion(key)?.ddic;
    if (!oldDef || !newDef || oldDef.kind !== newDef.kind) continue;

    if (newDef.kind === "domain" && oldDef.kind === "domain") {
      if (newDef.length < oldDef.length)
        push(
          key,
          "BLOCK",
          `Domain ${name} length reduced from ${oldDef.length} to ${newDef.length}`,
          "length",
        );
      else if (newDef.length > oldDef.length)
        push(key, "INFO", `Domain ${name} length increased to ${newDef.length}`, "length+");
      if ((newDef.decimals ?? 0) < (oldDef.decimals ?? 0))
        push(
          key,
          "BLOCK",
          `Domain ${name} decimals reduced from ${oldDef.decimals} to ${newDef.decimals ?? 0}`,
          "decimals",
        );
      continue;
    }

    if (newDef.kind === "dataElement" && oldDef.kind === "dataElement") {
      const o = resolveField(ctx, { name, rollname: name }, "before");
      const n = resolveField(ctx, { name, rollname: name }, "after");
      if (o.length !== undefined && n.length !== undefined && n.length < o.length)
        push(key, "BLOCK", `Data element ${name} length reduced from ${o.length} to ${n.length}`, "length");
      else if (o.length !== undefined && n.length !== undefined && n.length > o.length)
        push(key, "INFO", `Data element ${name} length increased to ${n.length}`, "length+");
      if ((n.decimals ?? 0) < (o.decimals ?? 0))
        push(
          key,
          "BLOCK",
          `Data element ${name} decimals reduced from ${o.decimals} to ${n.decimals ?? 0}`,
          "decimals",
        );
      continue;
    }

    if (newDef.kind !== "table" || oldDef.kind !== "table" || type !== "TABL") continue;
    const rows = (oldDef as Table).rows ?? 0;
    const hasData = rows > 0 && (oldDef.tabclass ?? "TRANSP") !== "INTTAB";
    const oldFields = new Map(
      oldDef.fields.filter((f) => !f.name.startsWith(".")).map((f) => [f.name.toUpperCase(), f]),
    );
    const newFields = new Map(
      newDef.fields.filter((f) => !f.name.startsWith(".")).map((f) => [f.name.toUpperCase(), f]),
    );

    for (const [fname] of oldFields) {
      if (newFields.has(fname)) continue;
      const uses = fieldUses(ctx, name, fname);
      if (uses.length > 0) {
        push(
          key,
          "BLOCK",
          `Field ${name}-${fname} is removed or renamed, but ${uses.length} place(s) still use it (first: ${uses[0]?.from}${uses[0]?.line ? ` line ${uses[0].line}` : ""})`,
          `removed|${fname}`,
          { ref: uses[0]?.from },
        );
        for (const u of uses) {
          out.push(
            ctx.finding({
              check: "ddic_consistency",
              severity: "BLOCK",
              object: u.from,
              line: u.line,
              ref: key,
              message: `Uses field ${name}-${fname}, which this change removes`,
              fingerprint: `ddic_consistency|${u.from}|uses|${name}-${fname}`,
            }),
          );
        }
      } else if (hasData) {
        push(
          key,
          "WARN",
          `Field ${name}-${fname} is removed from a table with about ${rows} rows: its data is lost`,
          `dropped|${fname}`,
        );
      } else {
        push(
          key,
          "INFO",
          `Field ${name}-${fname} is removed; no code uses it and the table has no data`,
          `dropped|${fname}`,
        );
      }
    }

    for (const [fname, nf] of newFields) {
      const of = oldFields.get(fname);
      if (!of) {
        push(key, "INFO", `Field ${name}-${fname} added`, `added|${fname}`);
        continue;
      }
      const o = resolveField(ctx, of, "before");
      const n = resolveField(ctx, nf, "after");
      const sameRollname =
        (of.rollname ?? "").toUpperCase() === (nf.rollname ?? "").toUpperCase() && !!of.rollname;
      if (!sameRollname) {
        if (o.length !== undefined && n.length !== undefined && n.length < o.length)
          push(
            key,
            "BLOCK",
            `Field ${name}-${fname} length reduced from ${o.length} to ${n.length}`,
            `length|${fname}`,
          );
        else if (o.length !== undefined && n.length !== undefined && n.length > o.length)
          push(key, "INFO", `Field ${name}-${fname} length increased to ${n.length}`, `length+|${fname}`);
        if ((n.decimals ?? 0) < (o.decimals ?? 0))
          push(
            key,
            "BLOCK",
            `Field ${name}-${fname} decimals reduced from ${o.decimals} to ${n.decimals ?? 0}`,
            `decimals|${fname}`,
          );
        if (hasData && incompatible(o.type, n.type))
          push(
            key,
            "BLOCK",
            `Field ${name}-${fname} changes type from ${o.type} to ${n.type} on a table with about ${rows} rows`,
            `type|${fname}`,
          );
      }
    }

    const oldKey = [...oldFields.values()]
      .filter((f) => f.key)
      .map((f) => f.name.toUpperCase())
      .join(",");
    const newKey = [...newFields.values()]
      .filter((f) => f.key)
      .map((f) => f.name.toUpperCase())
      .join(",");
    if (oldKey !== newKey && hasData)
      push(
        key,
        "BLOCK",
        `Key of ${name} changes from (${oldKey}) to (${newKey}) on a table with about ${rows} rows`,
        "key",
      );
  }
  return out;
}
