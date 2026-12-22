import type { BusinessTest } from "@triage/core";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { parse } from "yaml";

export function parseTestCatalog(source: string): BusinessTest[] {
  const rows: unknown = parse(source, { maxAliasCount: 0 });
  if (!Array.isArray(rows) || rows.length > 5000) throw new Error("Expected a list of up to 5000 tests");
  const seen = new Set<string>();
  const list = (v: unknown, pattern: RegExp): v is string[] =>
    Array.isArray(v) &&
    v.length > 0 &&
    v.length <= 100 &&
    v.every((s) => typeof s === "string" && pattern.test(s)) &&
    new Set(v).size === v.length;
  return rows.map((row, i) => {
    if (
      !row ||
      typeof row !== "object" ||
      Object.keys(row).some((k) => !["id", "title", "objects", "covers"].includes(k)) ||
      typeof row.id !== "string" ||
      !/^[\w./-]{1,160}$/.test(row.id) ||
      seen.has(row.id) ||
      typeof row.title !== "string" ||
      !row.title.trim() ||
      row.title.length > 200 ||
      !list(row.objects, /^[A-Z0-9]{4}:[^\s]{1,180}$/) ||
      !list(row.covers, /^[\w./-]{1,160}$/)
    )
      throw new Error("Invalid or duplicate test definition at row " + (i + 1));
    seen.add(row.id);
    return { id: row.id, title: row.title, objects: row.objects, covers: row.covers };
  });
}

export type TestRun = { test: string; result: "passed" | "failed" | "skipped" };
function junit(text: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true)
    throw new Error("Invalid JUnit XML or prohibited declaration");
  const xml = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@",
    processEntities: false,
    parseTagValue: false,
    trimValues: true,
    maxNestedTags: 32,
    isArray: (name) => ["testcase", "testsuite"].includes(name),
  }).parse(text);
  const rows: string[][] = [];
  type Suite = { testsuite?: Suite[]; testcase?: Array<Record<string, unknown>> };
  function walk(suite: Suite) {
    for (const child of suite.testsuite ?? []) walk(child);
    for (const c of suite.testcase ?? []) {
      if (!c || typeof c !== "object" || typeof c["@name"] !== "string")
        throw new Error("Each JUnit testcase needs a name");
      const statuses = [c["@status"], c["@result"]]
        .filter((x) => x !== undefined)
        .map((x) => String(x).toLowerCase());
      const failed =
        ["failure", "error", "flakyFailure", "flakyError", "rerunFailure", "rerunError"].some((k) =>
          Object.hasOwn(c, k),
        ) || statuses.some((status) => ["failed", "failure", "error"].includes(status));
      const skip =
        Object.hasOwn(c, "skipped") ||
        statuses.some((status) =>
          ["skipped", "notrun", "disabled", "ignored", "suppressed"].includes(status),
        );
      if (
        !failed &&
        !skip &&
        statuses.some((status) => !["run", "passed", "success", "completed"].includes(status))
      )
        throw new Error("Unknown JUnit outcome");
      rows.push([c["@name"], failed ? "failed" : skip ? "skipped" : "passed"]);
    }
  }
  if (xml.testsuites) walk(xml.testsuites);
  else if (xml.testsuite) walk(xml);
  else throw new Error("Expected JUnit testsuite or testsuites");
  return rows;
}
function csv(text: string) {
  const lines = text.trim().split(/\r?\n/);
  if (!/^test\s*,\s*result$/i.test(lines.shift() ?? "")) throw new Error("Expected CSV header test,result");
  return lines.map((line) => {
    if (line.length > 512) throw new Error("Invalid CSV record length");
    const match = /^(?:"((?:[^"]|"")*)"|([^",]+)),\s*"?([a-z]+)"?$/i.exec(line.trim());
    if (!match || line.split('"').length % 2 !== 1) throw new Error("Invalid two-column CSV record");
    return [(match[1] ?? match[2] ?? "").replaceAll('""', '"'), match[3] ?? ""];
  });
}
export function parseTestReport(format: "junit" | "csv", source: string): TestRun[] {
  if (Buffer.byteLength(source) > 1024 * 1024) throw new Error("Report exceeds 1 MiB");
  const text = source.replace(/^\uFEFF/, "");
  const rows = format === "csv" ? csv(text) : junit(text);
  if (!rows.length || rows.length > 2000) throw new Error("Expected 1 to 2000 results");
  const seen = new Set<string>();
  return rows.map((row) => {
    const test = row[0]?.trim(),
      result = row[1]?.trim().toLowerCase();
    if (!test || test.length > 200 || Array.from(test).some((c) => c.charCodeAt(0) < 32) || seen.has(test))
      throw new Error("Missing, duplicate or invalid test ID");
    if (result !== "passed" && result !== "failed" && result !== "skipped")
      throw new Error("Expected passed, failed or skipped");
    seen.add(test);
    return { test, result };
  });
}
