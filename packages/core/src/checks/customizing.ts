import type { GateContext } from "../gate/context";
import type { Finding } from "../model/types";

/** Check 11: customizing keys written differently elsewhere. */

function stable(values: Record<string, string>): string {
  return JSON.stringify(
    Object.keys(values)
      .sort()
      .map((k) => [k, values[k]]),
  );
}

function diff(a: Record<string, string>, b: Record<string, string>): string {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return keys
    .filter((k) => a[k] !== b[k])
    .map((k) => `${k}: ${b[k] ?? "(none)"} vs ${a[k] ?? "(none)"}`)
    .join(", ");
}

export function customizingConflict(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  const direct = ctx.idx.landscape.state[ctx.target.sid]?.customizing ?? [];
  for (const e of ctx.change.customizing) {
    const table = e.table.toUpperCase();
    for (const other of ctx.inFlight()) {
      const theirs = other.customizing.find((c) => c.table.toUpperCase() === table && c.key === e.key);
      if (!theirs || stable(theirs.values) === stable(e.values)) continue;
      out.push(
        ctx.finding({
          check: "customizing_conflict",
          severity: "BLOCK",
          object: `TABL:${table}`,
          ref: other.id,
          message: `${other.id} (${other.author}) writes ${table} key ${e.key} with different values (${diff(e.values, theirs.values)})`,
          fingerprint: `customizing_conflict|${table}|${e.key}|${other.id}`,
        }),
      );
    }
    const local = direct.find((c) => c.direct && c.table.toUpperCase() === table && c.key === e.key);
    if (local && stable(local.values) !== stable(e.values)) {
      out.push(
        ctx.finding({
          check: "customizing_conflict",
          severity: "WARN",
          object: `TABL:${table}`,
          message: `${table} key ${e.key} was maintained directly in ${ctx.target.sid}; this change overwrites it (${diff(e.values, local.values)})`,
          fingerprint: `customizing_conflict|direct|${table}|${e.key}`,
        }),
      );
    }
  }
  return out;
}
