import { scanCodeRules } from "../abap/rules";
import { isCodeKey, sourceOf } from "../abap/source";
import type { GateContext } from "../gate/context";
import { objectType } from "../model/landscape";
import type { Finding, ObjectVersion } from "../model/types";

/** Check 8: code rules on the changed code. A hit the target's version already has is INFO. */

const WARN_RULES = new Set(["native_sql"]);

function scanVersion(key: string, ver: ObjectVersion | undefined) {
  const src = sourceOf(ver);
  if (src === undefined || !ver) return [];
  const isFunc = objectType(key) === "FUNC";
  const fmInputs = isFunc
    ? (ver.attrs?.params ?? [])
        .filter((p) => p.kind !== "exporting" && p.kind !== "raising")
        .map((p) => p.name)
    : undefined;
  return scanCodeRules(src, { rfc: isFunc && ver.attrs?.rfc === true, fmInputs });
}

export function codeRules(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  for (const item of ctx.change.items) {
    if (item.op !== "modify" || !isCodeKey(item.key)) continue;
    const hits = scanVersion(item.key, ctx.changeVersion(item.key));
    if (hits.length === 0) continue;
    const old = new Map<string, number>();
    for (const h of scanVersion(item.key, ctx.version(item.key, "before")))
      old.set(h.fingerprint, (old.get(h.fingerprint) ?? 0) + 1);
    for (const h of hits) {
      const left = old.get(h.fingerprint) ?? 0;
      if (left > 0) old.set(h.fingerprint, left - 1);
      out.push(
        ctx.finding({
          check: "code_rules",
          rule: h.rule,
          severity: WARN_RULES.has(h.rule) ? "WARN" : "BLOCK",
          object: item.key,
          line: h.line,
          message: h.message,
          fingerprint: `code_rules|${item.key}|${h.fingerprint}`,
          preExisting: left > 0,
        }),
      );
    }
  }
  return out;
}
