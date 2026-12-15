import { Config, MemoryFile, Registry, Version } from "@abaplint/core";
import { type ActiveMap, type LandscapeIndex, objectName, objectType } from "../model/landscape";
import type { FuncParam, ObjectVersion } from "../model/types";
import { hashParts } from "./hash";
import { normLine } from "./parse";
import { fileStem } from "./source";
import { ddicXml, type FugrFunction, fugrXml, progXml } from "./xml";

/**
 * Runs abaplint's syntax check over every object active in a system state. This is the "syntax in
 * the target system's context" engine: the registry holds exactly what the target would hold, at the
 * target's ABAP release, so unknown classes, methods, parameters, constants, types, tables, fields
 * and includes show up as errors. Results are memoized by file content.
 */

export interface WorkspaceFile {
  name: string;
  content: string;
  key: string;
  /** Lines added in front of the scenario source (a FUNCTION wrapper), subtracted from issue rows. */
  rowOffset: number;
}

export interface AbapIssue {
  key: string;
  /** 1-based row in the object's own source; undefined for XML-only objects. */
  row?: number | undefined;
  rule: string;
  message: string;
  lineText: string;
  /** key|rule|message|normalized line: stable across line shifts. */
  fingerprint: string;
}

export const ERROR_RULES = [
  "parser_error",
  "structure",
  "check_syntax",
  "unknown_types",
  "check_include",
  "cds_parser_error",
] as const;

/** Maps a SAP_BASIS level like "758 SP02" to the abaplint version that parses it. */
export function abapVersion(components: Record<string, string> | undefined): Version {
  const basis = components?.SAP_BASIS ?? components?.sap_basis;
  if (!basis) return Version.v758;
  const m = /^(\d{3,4})(?: SP(\d+))?/.exec(basis);
  if (!m) return Version.v758;
  const rel = Number(m[1]);
  const sp = Number(m[2] ?? 0);
  if (rel < 702) return Version.v700;
  if (rel < 740) return Version.v702;
  if (rel === 740) return sp >= 8 ? Version.v740sp08 : sp >= 5 ? Version.v740sp05 : Version.v740sp02;
  const direct: Record<number, Version> = {
    750: Version.v750,
    751: Version.v751,
    752: Version.v752,
    753: Version.v753,
    754: Version.v754,
    755: Version.v755,
    756: Version.v756,
    757: Version.v757,
    758: Version.v758,
  };
  if (direct[rel]) return direct[rel];
  if (rel > 758 && rel < 800) return Version.v758;
  return Version.v816;
}

function startsWithFunction(src: string): boolean {
  for (const raw of src.split(/\r?\n/)) {
    const l = raw.trim();
    if (l === "" || l.startsWith("*") || l.startsWith('"')) continue;
    return /^FUNCTION\s/i.test(l);
  }
  return false;
}

/** Files abaplint needs to represent a system state. */
export function stateFiles(idx: LandscapeIndex, active: ActiveMap): WorkspaceFile[] {
  const files: WorkspaceFile[] = [];
  const groups = new Map<string, Array<{ key: string; ver: ObjectVersion }>>();

  for (const [key, v] of active) {
    const ver = idx.version(key, v);
    if (!ver || ver.deleted) continue;
    const type = objectType(key);
    const stem = fileStem(key);
    if (ver.files && type !== "FUNC") {
      for (const [name, content] of Object.entries(ver.files))
        files.push({ name, content, key, rowOffset: 0 });
      continue;
    }
    switch (type) {
      case "CLAS":
      case "INTF":
        if (ver.source !== undefined)
          files.push({ name: `${stem}.${type.toLowerCase()}.abap`, content: ver.source, key, rowOffset: 0 });
        break;
      case "PROG": {
        if (ver.source === undefined) break;
        const pt = ver.attrs?.programType;
        files.push({ name: `${stem}.prog.abap`, content: ver.source, key, rowOffset: 0 });
        files.push({
          name: `${stem}.prog.xml`,
          content: progXml(objectName(key), pt === "include" ? "I" : pt === "module_pool" ? "M" : "1"),
          key,
          rowOffset: 0,
        });
        break;
      }
      case "FUNC": {
        const group = (ver.attrs?.group ?? objectName(key)).toUpperCase();
        const list = groups.get(group) ?? [];
        list.push({ key, ver });
        groups.set(group, list);
        break;
      }
      case "TABL":
      case "DTEL":
      case "DOMA":
      case "TTYP":
        if (ver.ddic) {
          let rowKind: "S" | "E" | "R" | undefined;
          if (ver.ddic.kind === "tableType") {
            const row = ver.ddic.rowType.toUpperCase();
            rowKind = active.has(`DTEL:${row}`) ? "E" : active.has(`CLAS:${row}`) ? "R" : "S";
          }
          files.push({
            name: `${stem}.${type.toLowerCase()}.xml`,
            content: ddicXml(objectName(key), ver.ddic, rowKind),
            key,
            rowOffset: 0,
          });
        }
        break;
      case "DDLS":
        if (ver.source !== undefined)
          files.push({ name: `${stem}.ddls.asddls`, content: ver.source, key, rowOffset: 0 });
        break;
      default:
        break;
    }
  }

  for (const [group, fms] of groups) {
    const g = group.toLowerCase().replace(/\//g, "#");
    const fns: FugrFunction[] = fms.map(({ key, ver }) => ({
      name: objectName(key),
      rfc: ver.attrs?.rfc === true,
      params: (ver.attrs?.params ?? []) as FuncParam[],
    }));
    const groupKey = `FUGR:${group}`;
    files.push({ name: `${g}.fugr.xml`, content: fugrXml(group, fns), key: groupKey, rowOffset: 0 });
    files.push({
      name: `${g}.fugr.l${g}top.abap`,
      content: `FUNCTION-POOL ${g}.`,
      key: groupKey,
      rowOffset: 0,
    });
    files.push({
      name: `${g}.fugr.sapl${g}.abap`,
      content: `INCLUDE l${g}top.`,
      key: groupKey,
      rowOffset: 0,
    });
    for (const { key, ver } of fms) {
      const name = objectName(key);
      const fmStem = name.toLowerCase().replace(/\//g, "#");
      if (ver.files) {
        for (const [fname, content] of Object.entries(ver.files))
          if (fname.endsWith(".abap")) files.push({ name: fname, content, key, rowOffset: 0 });
        continue;
      }
      const src = ver.source ?? "";
      const wrapped = startsWithFunction(src);
      files.push({
        name: `${g}.fugr.${fmStem}.abap`,
        content: wrapped ? src : `FUNCTION ${name.toLowerCase()}.\n${src}\nENDFUNCTION.`,
        key,
        rowOffset: wrapped ? 0 : 1,
      });
    }
  }
  return files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const issueCache = new Map<string, AbapIssue[]>();

export interface CheckOptions {
  version: Version;
  errorNamespace: string;
}

/** abaplint errors for every object in the file set (memoized by content). */
export function checkFiles(files: readonly WorkspaceFile[], opts: CheckOptions): AbapIssue[] {
  const cacheKey = hashParts([
    opts.version,
    opts.errorNamespace,
    ...files.flatMap((f) => [f.name, f.content]),
  ]);
  const hit = issueCache.get(cacheKey);
  if (hit) return hit;

  const rules: Record<string, boolean> = {};
  for (const r of ERROR_RULES) rules[r] = true;
  const reg = new Registry(
    new Config(
      JSON.stringify({
        global: { files: "/**/*.*" },
        syntax: { version: opts.version, errorNamespace: opts.errorNamespace },
        rules,
      }),
    ),
  );
  const byName = new Map<string, WorkspaceFile>();
  for (const f of files) {
    byName.set(f.name.toLowerCase(), f);
    reg.addFile(new MemoryFile(f.name, f.content));
  }
  reg.parse();

  const out: AbapIssue[] = [];
  const seen = new Set<string>();
  for (const issue of reg.findIssues()) {
    const fname = issue
      .getFilename()
      .replace(/^.*[\\/]/, "")
      .toLowerCase();
    const wf = byName.get(fname);
    if (!wf) continue;
    const isXml = fname.endsWith(".xml");
    const rawRow = issue.getStart().getRow();
    const row = isXml ? undefined : Math.max(1, rawRow - wf.rowOffset);
    const lines = wf.content.split(/\r?\n/);
    const lineText = isXml ? "" : (lines[rawRow - 1] ?? "");
    const rule = issue.getKey();
    const message = issue.getMessage();
    // An include nobody includes is dead code, not a syntax error.
    if (rule === "check_include" && /not used anywhere/i.test(message)) continue;
    const fingerprint = `${wf.key}|${rule}|${message.toLowerCase()}|${normLine(lineText)}`;
    const dedupe = `${fingerprint}|${row ?? ""}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    out.push({ key: wf.key, row, rule, message, lineText: lineText.trim(), fingerprint });
  }
  if (issueCache.size > 2000) issueCache.clear();
  issueCache.set(cacheKey, out);
  return out;
}

/** Error namespace for abaplint: the customer namespace plus local classes, types and interfaces. */
export function errorNamespaceFor(customerNs: RegExp): string {
  return `(?:${customerNs.source})|^(LCL_|TY_|LIF_)`;
}
