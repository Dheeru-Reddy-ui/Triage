import { Config, MemoryFile, Registry, Version } from "@abaplint/core";

/**
 * Parse-only sanity check for ABAP sources in scenario files: finds statements abaplint can't parse
 * and broken structures (a METHOD without ENDMETHOD and so on). It doesn't resolve types or
 * references; the gate's syntax check does that. Used before sealing the held-out set, when a
 * typo in a case could no longer be fixed afterwards.
 */

export interface ParseProblem {
  /** Caller's label for the source, e.g. "H-017 CLAS:ZCL_OF_TAX v2". */
  label: string;
  line: number;
  message: string;
}

export interface SourceToCheck {
  label: string;
  /** Object key, e.g. CLAS:ZCL_OF_TAX. Decides the file name abaplint sees. */
  key: string;
  source: string;
}

const CONFIG = JSON.stringify({
  global: { files: "/**/*.*" },
  syntax: { version: Version.v758, errorNamespace: "^(Z|Y|LCL_|TY_|LIF_)" },
  rules: { parser_error: true, structure: true },
});
const KEYS = new Set(["parser_error", "structure"]);

function fileNameFor(key: string, n: number): string {
  const [type, name = ""] = key.split(":");
  const lower = name.toLowerCase();
  switch (type) {
    case "CLAS":
      return `${lower}.clas.abap`;
    case "INTF":
      return `${lower}.intf.abap`;
    case "PROG":
      return `${lower}.prog.abap`;
    default:
      // Function modules and other code parse fine as a program at statement level.
      return `zcheck${String(n).padStart(5, "0")}.prog.abap`;
  }
}

export function parseCheck(sources: SourceToCheck[]): ParseProblem[] {
  const problems: ParseProblem[] = [];
  const seen = new Map<string, ParseProblem[]>();
  sources.forEach((s, n) => {
    const cacheKey = `${s.key}\u0000${s.source}`;
    const cached = seen.get(cacheKey);
    if (cached) {
      for (const p of cached) problems.push({ ...p, label: s.label });
      return;
    }
    const reg = new Registry(new Config(CONFIG));
    reg.addFile(new MemoryFile(fileNameFor(s.key, n), s.source));
    reg.parse();
    const found = reg
      .findIssues()
      .filter((i) => KEYS.has(i.getKey()))
      .map((i) => ({ label: s.label, line: i.getStart().getRow(), message: i.getMessage() }));
    seen.set(cacheKey, found);
    problems.push(...found);
  });
  return problems;
}
