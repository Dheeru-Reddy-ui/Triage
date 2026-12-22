import { diff3Merge } from "node-diff3";
import { parseAbap } from "./abap/parse";
import { scanSecrets } from "./abap/secrets";
import { abapVersion, compareStates, errorNamespaceFor, stateFiles, workspaceFor } from "./abap/workspace";
import { matchPattern, resolveConfig } from "./model/config";
import { type LandscapeIndex, objectName, objectType } from "./model/landscape";
import type { GateConfig } from "./model/types";

export interface RetrofitInput {
  key: string;
  package: string;
  base: string | null;
  maintenance: string | null;
  project: string | null;
  config: GateConfig;
  blocked?: string | undefined;
}
export type RetrofitChoice = "maintenance" | "project" | "both";
export interface Conflict {
  base: string[];
  maintenance: string[];
  project: string[];
}
export interface RetrofitPlan {
  kind: "auto" | "semi" | "manual";
  reason: string;
  conflicts: Conflict[];
  candidate: string | null;
}
export const manualRetrofit = (reason: string): RetrofitPlan => ({
  kind: "manual",
  reason,
  conflicts: [],
  candidate: null,
});

export function planRetrofit(input: RetrofitInput, choices?: readonly RetrofitChoice[]): RetrofitPlan {
  const { key, package: pkg, base, maintenance, project } = input;
  if (input.blocked) return manualRetrofit(input.blocked);
  const cfg = resolveConfig(input.config);
  if (!pkg || cfg.protectedPackages.some((rule) => matchPattern(rule.pattern, pkg)))
    return manualRetrofit("A template owner must review this package.");
  if (!cfg.customerNamespace.test(objectName(key))) return manualRetrofit("SAP or non-customer object.");
  if (!["PROG", "CLAS", "INTF"].includes(objectType(key)))
    return manualRetrofit("Dictionary, configuration and non-source changes need manual review.");
  if (!base?.trim() || !maintenance?.trim() || !project?.trim())
    return manualRetrofit(
      "Missing common base, source or project version. Check additions and deletions manually.",
    );
  for (const s of [base, maintenance, project]) {
    if (s.length > 120000 || s.split("\n").length > 2000 || /^(?:<<<<<<<|=======|>>>>>>>)/m.test(s))
      return manualRetrofit("Source exceeds the merge limit or contains conflict markers.");
    const parsed = parseAbap(s);
    if (scanSecrets(parsed.stmts, parsed.lines).length)
      return manualRetrofit("Remove hard-coded credentials before merging.");
  }
  if (project === base || project === maintenance || base === maintenance)
    return {
      kind: "auto",
      reason: project === base ? "Only maintenance changed." : "No competing edits.",
      candidate: project === base ? maintenance : project,
      conflicts: [],
    };
  const lines = (s: string) => s.split(/\r?\n/);
  const regions = diff3Merge(lines(maintenance), lines(base), lines(project));
  const conflicts: Conflict[] = [];
  const result: string[] = [];
  for (const region of regions) {
    if (region.ok) {
      result.push(...region.ok);
      continue;
    }
    const { a, b, o } = region.conflict;
    const choice = choices?.[conflicts.length];
    conflicts.push({ base: o, maintenance: a, project: b });
    if (choice === "both" || choice === "maintenance") result.push(...a);
    if (choice === "both" || choice === "project") result.push(...b);
  }
  if (conflicts.length && choices?.length !== conflicts.length)
    return {
      kind: "manual",
      reason: "Overlapping edits need a reviewed resolution.",
      conflicts,
      candidate: null,
    };
  return {
    kind: "semi",
    reason: conflicts.length
      ? "Review the proposed conflict resolution."
      : "The edits affect separate lines.",
    conflicts,
    candidate: result.join(project.includes("\r\n") ? "\r\n" : "\n"),
  };
}

// Validate the candidate against the project and its dependents, including prior accepted revisions.
export function validateRetrofit(
  idx: LandscapeIndex,
  target: string,
  overlay: ReadonlyMap<string, string>,
  key: string,
  source: string,
): string | null {
  if (!source.trim()) return "Empty result.";
  const files = stateFiles(idx, idx.active(target)).map((f) =>
    f.name.endsWith(".abap") && overlay.has(f.key) ? { ...f, content: overlay.get(f.key) as string } : f,
  );
  const own = files.filter((f) => f.key === key && f.name.endsWith(".abap"));
  if (own.length !== 1) return "Project source is missing or split across multiple files.";
  const next = files.map((f) => (f === own[0] ? { ...f, content: source } : f));
  const options = {
    version: abapVersion(idx.system(target).components),
    errorNamespace: errorNamespaceFor(resolveConfig(idx.landscape.config).customerNamespace),
  };
  const { before, after } = compareStates(files, next, options);
  const known = new Set(before.map((i) => i.fingerprint));
  const error =
    own[0]?.content === source
      ? workspaceFor(files, options)
          .allIssues()
          .find((i) => i.key === key)
      : after.find((i) => i.key === key || !known.has(i.fingerprint));
  if (error)
    return "abaplint rejected " + error.key + " at line " + (error.row ?? "?") + " (" + error.rule + ").";
  return null;
}
