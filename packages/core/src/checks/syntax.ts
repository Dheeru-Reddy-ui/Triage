import { isCodeKey, sourceOf } from "../abap/source";
import { type StructuralIssue, structuralIssues } from "../abap/structure";
import type { GateContext } from "../gate/context";
import { objectName, objectType } from "../model/landscape";
import type { Finding } from "../model/types";

/**
 * Check 4, syntax_target: syntax errors that exist in the target after the import and not before,
 * on any object (changed objects and unchanged callers or dependents), at the target's ABAP release.
 *
 * Errors come from abaplint plus the structural checks abaplint lacks (SQL columns outside the
 * select list, REDEFINITION of a method no superclass has). Like the target's own syntax check,
 * each object gets one finding: its first new error; the message counts the ones after it, which
 * are often consequences of the first. Errors the target already had are INFO on changed objects.
 */

interface SyntaxIssue {
  key: string;
  row?: number | undefined;
  rule: string;
  message: string;
  fingerprint: string;
}

/** Code objects whose structural errors can differ between before and after. */
function structuralCandidates(ctx: GateContext): string[] {
  const keys = new Set<string>();
  const uses = ctx.usesAfterIndex();
  const queue: string[] = [];
  const seen = new Set<string>();
  for (const item of ctx.change.items) {
    keys.add(item.key);
    queue.push(objectName(item.key).toUpperCase());
  }
  // Users of a changed object, and users of tables that include a changed structure.
  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (seen.has(name)) continue;
    seen.add(name);
    for (const u of uses.get(name) ?? []) {
      keys.add(u.from);
      if (objectType(u.from) === "TABL" && seen.size < 200) queue.push(objectName(u.from).toUpperCase());
    }
  }
  return [...keys].filter(isCodeKey).sort();
}

function structural(
  ctx: GateContext,
  state: "before" | "after",
  keys: string[],
): Array<StructuralIssue & { key: string }> {
  const members = ctx.members(state);
  const look = {
    table: (name: string) => {
      const m = members.members(`TABL:${name}`);
      // Only transparent tables have a column list worth checking against.
      return m && members.versionOf(`TABL:${name}`)?.ddic?.kind === "table" ? m : undefined;
    },
    classMembers: (name: string) => members.members(`CLAS:${name}`),
  };
  const out: Array<StructuralIssue & { key: string }> = [];
  for (const key of keys) {
    const ver = ctx.version(key, state);
    if (!ver || ver.deleted) continue;
    const src = sourceOf(ver);
    if (src === undefined) continue;
    for (const i of structuralIssues(src, look)) out.push({ ...i, key });
  }
  return out;
}

export function syntaxTarget(ctx: GateContext): Finding[] {
  const changed = new Set(ctx.change.items.map((i) => i.key));
  const before: SyntaxIssue[] = [...ctx.abapIssues("before")];
  const afterAbap = ctx.abapIssues("after");
  const after: SyntaxIssue[] = [...afterAbap];

  const candidates = structuralCandidates(ctx);
  const toIssue = (i: StructuralIssue & { key: string }): SyntaxIssue => ({
    key: i.key,
    row: i.row,
    rule: i.rule,
    message: i.message,
    fingerprint: `${i.key}|${i.rule}|${i.subject}|${i.code}`,
  });
  for (const i of structural(ctx, "before", candidates)) before.push(toIssue(i));
  for (const i of structural(ctx, "after", candidates)) {
    // abaplint may report the same error in the same statement; keep one.
    const dup = afterAbap.some(
      (a) =>
        a.key === i.key &&
        a.row !== undefined &&
        a.row >= i.rows[0] &&
        a.row <= i.rows[1] &&
        a.message.toLowerCase().includes(i.name),
    );
    if (!dup) after.push(toIssue(i));
  }

  const beforeCounts = new Map<string, number>();
  for (const i of before) beforeCounts.set(i.fingerprint, (beforeCounts.get(i.fingerprint) ?? 0) + 1);

  const out: Finding[] = [];
  const introduced = new Map<string, SyntaxIssue[]>();
  for (const issue of after) {
    // Function groups are synthesized from their modules; only real catalog objects are reported.
    if (issue.key.startsWith("FUGR:") && !ctx.idx.objects.has(issue.key)) continue;
    const left = beforeCounts.get(issue.fingerprint) ?? 0;
    if (left > 0) {
      beforeCounts.set(issue.fingerprint, left - 1);
      if (changed.has(issue.key)) out.push(toFinding(ctx, issue, true, 0));
      continue;
    }
    const list = introduced.get(issue.key) ?? [];
    list.push(issue);
    introduced.set(issue.key, list);
  }
  for (const [, list] of introduced) {
    list.sort((a, b) => (a.row ?? Number.MAX_SAFE_INTEGER) - (b.row ?? Number.MAX_SAFE_INTEGER));
    out.push(toFinding(ctx, list[0] as SyntaxIssue, false, list.length - 1));
  }
  return out;
}

function toFinding(ctx: GateContext, issue: SyntaxIssue, preExisting: boolean, more: number): Finding {
  const changed = ctx.change.items.some((i) => i.key === issue.key);
  const who = changed ? "" : " (not in the change: a caller or dependent)";
  const rest = more > 0 ? ` (${more} more error${more === 1 ? "" : "s"} after it in this object)` : "";
  return ctx.finding({
    check: "syntax_target",
    rule: issue.rule,
    severity: "BLOCK",
    object: issue.key,
    line: issue.row,
    message: `Syntax error in ${ctx.target.sid}${who}: ${issue.message}${rest}`,
    fingerprint: `syntax_target|${issue.fingerprint}`,
    preExisting,
  });
}
