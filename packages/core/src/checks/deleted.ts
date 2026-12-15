import { candidateKeys } from "../abap/members";
import type { GateContext } from "../gate/context";
import { objectName, objectType } from "../model/landscape";
import type { Finding } from "../model/types";

/**
 * Check 13, deleted_referenced: the change deletes an object that objects active in the target still
 * reference after the import. A transaction pointing to a deleted program counts. Deleting a
 * remote-enabled function module is a WARN, since its external callers can't be seen.
 */
export function deletedReferenced(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  const uses = ctx.usesAfterIndex();
  for (const item of ctx.change.items) {
    if (item.op !== "delete") continue;
    const key = item.key;
    const name = objectName(key).toUpperCase();
    const dangling = (uses.get(name) ?? []).filter((u) => {
      if (u.from === key) return false;
      const keys = candidateKeys(u.ref.kind, u.ref.name);
      // Still dangling: the reference could only resolve to the deleted object.
      return keys.includes(key) && !keys.some((k) => ctx.after.has(k));
    });
    // Where a caller names the object itself, its parameter or member accesses add nothing.
    const namesPlainly = new Set(dangling.filter((u) => !u.ref.member).map((u) => u.from));
    const sites = dangling.filter((u) => !u.ref.member || !namesPlainly.has(u.from));
    const users = [...new Set(sites.map((s) => s.from))];
    if (users.length > 0) {
      out.push(
        ctx.finding({
          check: "deleted_referenced",
          severity: "BLOCK",
          object: key,
          ref: users[0],
          message: `${key} is deleted but still referenced by ${users.slice(0, 5).join(", ")}${users.length > 5 ? ` and ${users.length - 5} more` : ""}`,
          fingerprint: `deleted_referenced|${key}`,
        }),
      );
      const seen = new Set<string>();
      for (const s of sites) {
        const k = `${s.from}|${s.line ?? 0}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(
          ctx.finding({
            check: "deleted_referenced",
            severity: "BLOCK",
            object: s.from,
            line: s.line,
            ref: key,
            message: `References ${key}, which this change deletes`,
            fingerprint: `deleted_referenced|${s.from}|${key}`,
          }),
        );
      }
    }
    const old = ctx.version(key, "before");
    if (objectType(key) === "FUNC" && old?.attrs?.rfc === true) {
      out.push(
        ctx.finding({
          check: "deleted_referenced",
          severity: "WARN",
          object: key,
          message: `${key} is remote-enabled; callers in other systems can't be checked before it is deleted`,
          fingerprint: `deleted_referenced|${key}|rfc`,
        }),
      );
    }
  }
  return out;
}
