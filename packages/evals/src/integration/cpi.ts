import {
  type CpiEnvironment,
  checkIflow,
  type Finding,
  type IflowModel,
  type RegressionCase,
} from "@triage/core";
import { parseIflowEntries, type ZipEntry } from "@triage/ingest";
import {
  type CaseKind,
  type CaseResult,
  type Expected,
  I_PER_OPERATOR,
  sample,
  splice,
  worst,
} from "./cases";
import type { IflowArchive } from "./sources";

/**
 * CPI rule mutations: edits to SAP's real integration recipes (the `.iflw` BPMN, the Groovy scripts
 * a step runs, `parameters.prop`, `MANIFEST.MF`, a mapping) or to what the PRD tenant holds for
 * them, re-read by the archive parser and checked by the 10 rules for PRD. Only findings the
 * original didn't have count: the recipes have findings of their own (the false-positive review in
 * the report lists them by rule). A breaking mutation must raise its rule at its place with the
 * rule's severity; a harmless one must raise nothing.
 */

const PRD_NAME = "PRD";
const FLOOR = "1.0";
const SECRET = "test-kestrel-secret-0000";
const QA_HOST = "erp-qa.kestrel-retail.com";
const PROD_HOST = "erp.kestrel-retail.com";
const API_PATH = "/sap/opu/odata/sap/API_SALES_ORDER_SRV";

const ENDPOINT_KEY =
  /^(address|Address|url|URL|host|Host|endpoint|server|Server|hostname|serviceUrl|httpAddressWithoutQuery)$/;
const TIMEOUT_KEY =
  /^(httpRequestTimeout|requestTimeout|receiveTimeOut|receiveTimeout|socketTimeout|timeout|Timeout|connectTimeout|connectionTimeout)$/;
const PROCESS_DATA = /^([ \t]*)def\s+Message\s+processData\s*\(\s*Message\s+(\w+)\s*\)\s*\{[ \t]*(?=\r?$)/m;

export interface IflowUnit {
  archive: IflowArchive;
  model: IflowModel;
  bpmn: ZipEntry;
  xml: string;
  baseline: Finding[];
}

interface Candidate {
  op: string;
  kind: CaseKind;
  site: string;
  expected: Expected;
  entries?: (() => ZipEntry[]) | undefined;
  prd?: Record<string, string> | undefined;
  regression?: RegressionCase[] | undefined;
  /** Lines inserted into a script: the original's findings there move down. */
  shift?: { ref: string; from: number; by: number } | undefined;
}

export interface CpiContext {
  adapterMinimum: Record<string, string>;
}

function environments(ctx: CpiContext, prd: Record<string, string> = {}): CpiEnvironment[] {
  return [
    { name: "DEV", role: "DEV", parameters: {} },
    { name: "QAS", role: "QAS", parameters: {} },
    { name: PRD_NAME, role: "PRD", parameters: prd, adapterMinimum: ctx.adapterMinimum },
  ];
}

export function check(
  model: IflowModel,
  deployed: IflowModel,
  ctx: CpiContext,
  prd: Record<string, string> = {},
  regression: RegressionCase[] = [],
): Finding[] {
  const envs = environments(ctx, prd);
  return checkIflow(model, {
    target: envs[2] as CpiEnvironment,
    environments: envs,
    deployed,
    regressionCases: regression,
  });
}

/** Reads every archive and runs the rules on the originals: the units mutations start from. */
export function iflowUnits(archives: readonly IflowArchive[]): { units: IflowUnit[]; ctx: CpiContext } {
  const parsed: Array<{ archive: IflowArchive; model: IflowModel; bpmn: ZipEntry }> = [];
  for (const archive of archives) {
    const bpmn = archive.entries
      .filter((e) => e.name.endsWith(".iflw"))
      .sort((a, b) => (a.name < b.name ? -1 : 1))[0];
    const model = parseIflowEntries(archive.entries);
    if (bpmn && model) parsed.push({ archive, model, bpmn });
  }
  // Every adapter type has a floor of 1.0 in the PRD tenant, so operator `old_adapter` has one to cross.
  const types = new Set(parsed.flatMap((p) => p.model.adapters.map((a) => a.type)).filter(Boolean));
  const ctx: CpiContext = { adapterMinimum: Object.fromEntries([...types].sort().map((t) => [t, FLOOR])) };
  const units = parsed.map((p) => ({
    ...p,
    xml: p.bpmn.data.toString("utf8"),
    baseline: check(p.model, p.model, ctx),
  }));
  return { units, ctx };
}

// ---------------------------------------------------------------- XML edits

const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface Range {
  start: number;
  end: number;
}

/** The element with this id, from its `<` to the end of its closing tag. */
function elementRange(xml: string, id: string): Range | undefined {
  const at = xml.indexOf(` id="${id}"`);
  if (at < 0) return undefined;
  const start = xml.lastIndexOf("<", at);
  const name = /^<([\w:]+)/.exec(xml.slice(start))?.[1];
  const openEnd = xml.indexOf(">", at);
  if (!name || openEnd < 0) return undefined;
  if (xml[openEnd - 1] === "/") return { start, end: openEnd + 1 };
  const close = xml.indexOf(`</${name}>`, openEnd);
  return close < 0 ? undefined : { start, end: close + name.length + 3 };
}

/** The collaboration's own settings: its first extension block, before any participant. */
function collaborationRange(xml: string): Range | undefined {
  const c = /<(\w+):collaboration\b/.exec(xml);
  if (!c) return undefined;
  const p = c[1] as string;
  const open = xml.indexOf(`<${p}:extensionElements>`, c.index);
  const firstParticipant = xml.indexOf(`<${p}:participant`, c.index);
  if (open < 0 || (firstParticipant >= 0 && open > firstParticipant)) return undefined;
  const close = xml.indexOf(`</${p}:extensionElements>`, open);
  return close < 0 ? undefined : { start: open, end: close };
}

function propertyValueRange(xml: string, range: Range, key: string): Range | undefined {
  const re = new RegExp(
    `<ifl:property\\b[^>]*>\\s*<key>${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</key>\\s*(<value\\s*/>|<value>[\\s\\S]*?</value>)`,
  );
  const m = re.exec(xml.slice(range.start, range.end));
  if (!m) return undefined;
  const value = m[1] as string;
  const start = range.start + (m.index as number) + m[0].length - value.length;
  return { start, end: start + value.length };
}

function setProperty(xml: string, range: Range | undefined, key: string, value: string): string | undefined {
  if (!range) return undefined;
  const v = propertyValueRange(xml, range, key);
  return v ? splice(xml, v.start, v.end, `<value>${xmlEscape(value)}</value>`) : undefined;
}

function addProperty(xml: string, range: Range | undefined, key: string, value: string): string | undefined {
  if (!range) return undefined;
  const m = /<(\w+):extensionElements>/.exec(xml.slice(range.start, range.end));
  if (!m) return undefined;
  const at = range.start + (m.index as number) + m[0].length;
  return splice(
    xml,
    at,
    at,
    `<ifl:property><key>${key}</key><value>${xmlEscape(value)}</value></ifl:property>`,
  );
}

function replaceEntry(entries: ZipEntry[], name: string, data: string): ZipEntry[] {
  return entries.map((e) => (e.name === name ? { ...e, data: Buffer.from(data, "utf8") } : e));
}

// ---------------------------------------------------------------- candidates

const has = (u: IflowUnit, rule: string, ref: string) =>
  u.baseline.some((f) => f.rule === rule && f.ref === ref);
const versionAtLeast = (v: string, floor: string) => {
  const a = v.split(".").map(Number);
  const b = floor.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (Number.isNaN(d)) return false;
    if (d !== 0) return d > 0;
  }
  return true;
};

function cpiCandidates(u: IflowUnit): Candidate[] {
  const out: Candidate[] = [];
  const { model, xml, archive } = u;
  const id = model.id;
  const bpmn = (next: string | undefined) =>
    next === undefined ? undefined : () => replaceEntry(archive.entries, u.bpmn.name, next);
  const add = (c: Omit<Candidate, "op"> & { op: string }) => {
    if (c.entries !== undefined || c.prd !== undefined || c.regression !== undefined)
      out.push({ ...c, op: `cpi.${c.op}` });
  };
  const pass: Expected = { decision: "PASS", rules: [] };

  for (const a of model.adapters) {
    const range = elementRange(xml, a.id);
    const ref = `adapter:${a.id}`;
    const site = `${id} ${a.type} ${a.direction} ${a.id}`;
    if (a.direction === "receiver") {
      for (const [k, raw] of Object.entries(a.properties)) {
        if (!ENDPOINT_KEY.test(k)) continue;
        // A host written out; one built at run time (`${property.host}`) is no site.
        const literal = /^(https?:\/\/)([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)((?:[:/?#].*)?)$/.exec(raw);
        const whole = /^\{\{([^}]+)\}\}$/.exec(raw);
        const hostParam = /^https?:\/\/\{\{([^}]+)\}\}/.exec(raw);
        const npe = has(u, "non_production_endpoint", ref);
        if (literal && !npe) {
          const host = literal[2] as string;
          const dot = host.indexOf(".");
          const qa = dot < 0 ? `${host}-qa` : `${host.slice(0, dot)}-qa${host.slice(dot)}`;
          add({
            op: "qa_endpoint",
            kind: "breaking",
            site: `${site} ${k}`,
            expected: { decision: "BLOCK", rules: ["non_production_endpoint"], ref },
            entries: bpmn(setProperty(xml, range, k, `${literal[1]}${qa}${literal[3]}`)),
          });
        }
        if (literal)
          add({
            op: "prod_endpoint",
            kind: "harmless",
            site: `${site} ${k}`,
            expected: pass,
            entries: bpmn(setProperty(xml, range, k, `${literal[1]}${PROD_HOST}${literal[3]}`)),
          });
        const param = whole?.[1] ?? hostParam?.[1];
        // The tenant's value takes the shape of the one the archive ships: a URL, or a host and port.
        const shape = param ? model.parameters[param] : undefined;
        const value = (host: string) =>
          hostParam
            ? host
            : shape && /^https?:\/\//.test(shape)
              ? `https://${host}${API_PATH}`
              : shape && /^[\w.-]+(:\d+)?$/.test(shape)
                ? `${host}${/:\d+$/.exec(shape)?.[0] ?? ""}`
                : undefined;
        const qaValue = value(QA_HOST);
        const prodValue = value(PROD_HOST);
        if (param && !npe && qaValue !== undefined && prodValue !== undefined) {
          add({
            op: "qa_endpoint_in_tenant",
            kind: "breaking",
            site: `${site} {{${param}}}`,
            expected: { decision: "BLOCK", rules: ["non_production_endpoint"], ref },
            prd: { [param]: qaValue },
          });
          add({
            op: "prod_endpoint_in_tenant",
            kind: "harmless",
            site: `${site} {{${param}}}`,
            expected: pass,
            prd: { [param]: prodValue },
          });
        }
        // The archive ships the endpoint's value and nothing else gives it one: drop it.
        const shipped = param ? model.parameters[param] : undefined;
        if (
          param &&
          shipped &&
          shipped.trim() !== "" &&
          !/[<>]/.test(shipped) &&
          !has(u, "parameter_missing", `param:${param}`)
        ) {
          const prop = archive.entries.find((e) => e.name.endsWith("parameters.prop"));
          if (prop) {
            const text = prop.data.toString("utf8");
            const line = new RegExp(
              `^${param.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[=:].*(\\r?\\n|$)`,
              "m",
            ).exec(text);
            if (line)
              add({
                op: "drop_parameter_value",
                kind: "breaking",
                site: `${site} {{${param}}}`,
                expected: { decision: "BLOCK", rules: ["parameter_missing"], ref: `param:${param}` },
                entries: () =>
                  replaceEntry(
                    archive.entries,
                    prop.name,
                    splice(text, line.index, line.index + line[0].length),
                  ),
              });
          }
        }
      }
      for (const [k, raw] of Object.entries(a.properties)) {
        if (!TIMEOUT_KEY.test(k) || !/^\d+$/.test(raw) || Number(raw) <= 0) continue;
        if (!has(u, "no_timeout", ref))
          add({
            op: "zero_timeout",
            kind: "breaking",
            site: `${site} ${k}`,
            expected: { decision: "WARN", rules: ["no_timeout"], ref },
            entries: bpmn(setProperty(xml, range, k, "0")),
          });
        add({
          op: "raise_timeout",
          kind: "harmless",
          site: `${site} ${k}`,
          expected: pass,
          entries: bpmn(setProperty(xml, range, k, String(Number(raw) * 2))),
        });
      }
      if (!has(u, "hardcoded_credential", ref))
        add({
          op: "secret_in_adapter",
          kind: "breaking",
          site,
          expected: { decision: "BLOCK", rules: ["hardcoded_credential"], ref },
          entries: bpmn(addProperty(xml, range, "password", SECRET)),
        });
    }
    if (a.direction === "sender" && a.type === "HTTPS") {
      const raw = a.properties.xsrfProtection;
      const param = raw ? /^\{\{([^}]+)\}\}$/.exec(raw)?.[1] : undefined;
      if (raw === "1" && !has(u, "csrf_disabled", ref))
        add({
          op: "csrf_off",
          kind: "breaking",
          site,
          expected: { decision: "WARN", rules: ["csrf_disabled"], ref },
          entries: bpmn(setProperty(xml, range, "xsrfProtection", "0")),
        });
      if (raw === "0")
        add({
          op: "csrf_on",
          kind: "harmless",
          site,
          expected: pass,
          entries: bpmn(setProperty(xml, range, "xsrfProtection", "1")),
        });
      if (param && !has(u, "csrf_disabled", ref))
        add({
          op: "csrf_off_in_tenant",
          kind: "breaking",
          site: `${site} {{${param}}}`,
          expected: { decision: "WARN", rules: ["csrf_disabled"], ref },
          prd: { [param]: "0" },
        });
    }
    if (
      a.direction === "sender" &&
      a.type === "JMS" &&
      /^(1|true)$/i.test(a.properties.useDeadLetterQueue ?? "")
    )
      add({
        op: "no_dead_letter_queue",
        kind: "breaking",
        site,
        expected: { decision: "WARN", rules: ["unbounded_retry"], ref },
        entries: bpmn(setProperty(xml, range, "useDeadLetterQueue", "0")),
      });
    const version = a.properties.componentVersion;
    if (version && versionAtLeast(version, FLOOR) && !has(u, "deprecated_adapter", ref))
      add({
        op: "old_adapter_version",
        kind: "breaking",
        site: `${site} ${version}`,
        expected: { decision: "WARN", rules: ["deprecated_adapter"], ref },
        entries: bpmn(setProperty(xml, range, "componentVersion", "0.9")),
      });
  }

  // The integration flow's own settings.
  const collab = collaborationRange(xml);
  if (!has(u, "payload_logging", "iflow")) {
    add({
      op: "server_trace_on",
      kind: "breaking",
      site: id,
      expected: { decision: "BLOCK", rules: ["payload_logging"], ref: "iflow" },
      entries: bpmn(setProperty(xml, collab, "ServerTrace", "true")),
    });
    add({
      op: "log_level_debug",
      kind: "breaking",
      site: id,
      expected: { decision: "BLOCK", rules: ["payload_logging"], ref: "iflow" },
      entries: bpmn(setProperty(xml, collab, "log", "Debug")),
    });
    add({
      op: "log_level_info",
      kind: "harmless",
      site: id,
      expected: pass,
      entries: bpmn(setProperty(xml, collab, "log", "Info")),
    });
  }

  // Steps.
  for (const s of model.steps) {
    const range = elementRange(xml, s.id);
    if (!range) continue;
    const open = xml.slice(range.start, xml.indexOf(">", range.start) + 1);
    const name = /\sname="([^"]*)"/.exec(open)?.[1];
    if (name)
      add({
        op: "rename_step",
        kind: "harmless",
        site: `${id} ${s.id}`,
        expected: pass,
        entries: bpmn(
          splice(
            xml,
            range.start,
            range.start + open.length,
            open.replace(/(\sname=")[^"]*(")/, `$1${name} (checked)$2`),
          ),
        ),
      });
    if (s.loop?.maximum !== undefined && !has(u, "unbounded_retry", `step:${s.id}`)) {
      const inner = xml.slice(range.start, range.end);
      const m = /\sloopMaximum="[^"]*"/.exec(inner);
      if (m)
        add({
          op: "unbounded_loop",
          kind: "breaking",
          site: `${id} ${s.id}`,
          expected: { decision: "WARN", rules: ["unbounded_retry"], ref: `step:${s.id}` },
          entries: bpmn(splice(xml, range.start + m.index, range.start + m.index + m[0].length)),
        });
    }
  }

  // Exception subprocesses of main processes: the only one of its process.
  const called = new Set(
    [...xml.matchAll(/<key>processId<\/key>\s*<value>([^<]+)<\/value>/g)].map((m) => m[1]),
  );
  const subs = model.steps.filter((s) => s.activityType === "ErrorEventSubProcessTemplate");
  for (const s of subs) {
    const proc = (model.processes ?? []).find((p) => p.name === s.process);
    if (!proc || called.has(proc.id) || subs.filter((x) => x.process === s.process).length !== 1) continue;
    const range = elementRange(xml, s.id);
    if (!range) continue;
    const inner = xml.slice(range.start, range.end);
    const tag = /^<([\w:]+)/.exec(inner)?.[1] ?? "";
    if (inner.split(`<${tag}`).length !== 2) continue; // a nested subprocess: the range is unsure
    add({
      op: "drop_exception_subprocess",
      kind: "breaking",
      site: `${id} ${proc.name}`,
      expected: { decision: "WARN", rules: ["missing_exception_subprocess"], ref: `process:${proc.id}` },
      entries: bpmn(splice(xml, range.start, range.end)),
    });
  }

  // Groovy scripts a Script step runs.
  const run = new Set(
    model.steps
      .filter((s) => s.activityType === "Script" && s.properties.script)
      .map((s) => s.properties.script),
  );
  for (const script of model.scripts) {
    if (script.language !== "groovy" || !run.has(script.path.slice(script.path.lastIndexOf("/") + 1)))
      continue;
    const entry = archive.entries.find((e) => e.name === script.path);
    if (!entry) continue;
    const src = entry.data.toString("utf8");
    const ref = `script:${script.path}`;
    const site = `${id} ${script.path.slice(script.path.lastIndexOf("/") + 1)}`;
    const nl = src.includes("\r\n") ? "\r\n" : "\n";
    add({
      op: "script_comment",
      kind: "harmless",
      site,
      expected: pass,
      entries: () =>
        replaceEntry(archive.entries, entry.name, `// Reviewed: no change in behaviour${nl}${src}`),
      shift: { ref, from: 1, by: 1 },
    });
    const pd = PROCESS_DATA.exec(src);
    if (!pd) continue;
    const at = pd.index + pd[0].length; // end of the processData line, before its line break
    const lineNo = src.slice(0, at).split("\n").length; // 1-based line of processData's brace
    const indent = `${pd[1]}    `;
    const msg = pd[2] as string;
    const insert = (lines: string[]) => () =>
      replaceEntry(
        archive.entries,
        entry.name,
        splice(src, at, at, lines.map((l) => `${nl}${indent}${l}`).join("")),
      );
    const shift = (by: number) => ({ ref, from: lineNo + 1, by });
    add({
      op: "attach_payload",
      kind: "breaking",
      site,
      expected: { decision: "BLOCK", rules: ["payload_logging"], ref, line: lineNo + 2 },
      entries: insert([
        `def triageLog = messageLogFactory.getMessageLog(${msg})`,
        `triageLog.addAttachmentAsString("payload", ${msg}.getBody(String), "text/plain")`,
      ]),
      shift: shift(2),
    });
    add({
      op: "secret_in_script",
      kind: "breaking",
      site,
      expected: { decision: "BLOCK", rules: ["hardcoded_credential"], ref, line: lineNo + 1 },
      entries: insert([`def password = "${SECRET}"`]),
      shift: shift(1),
    });
    add({
      op: "groovy_eval",
      kind: "breaking",
      site,
      expected: { decision: "BLOCK", rules: ["groovy_dynamic_eval"], ref, line: lineNo + 1 },
      entries: insert([`def triageExpr = Eval.me(${msg}.getBody(String))`]),
      shift: shift(1),
    });
    add({
      op: "groovy_endless_loop",
      kind: "breaking",
      site,
      expected: { decision: "WARN", rules: ["groovy_unbounded_loop"], ref, line: lineNo + 1 },
      entries: insert(["while (true) { Thread.sleep(1000) }"]),
      shift: shift(1),
    });
    add({
      op: "log_personal_data",
      kind: "breaking",
      site,
      expected: { decision: "WARN", rules: ["groovy_personal_data_log"], ref, line: lineNo + 3 },
      entries: insert([
        `def triageLog = messageLogFactory.getMessageLog(${msg})`,
        `def customerEmail = ${msg}.getProperty("customerEmail")`,
        `triageLog.setStringProperty("customer", customerEmail)`,
      ]),
      shift: shift(3),
    });
  }

  // Mappings: a changed mapping needs a regression case.
  for (const path of model.mappings) {
    const entry = archive.entries.find((e) => e.name === path);
    if (!entry) continue;
    const changed = () => replaceEntry(archive.entries, path, `${entry.data.toString("utf8")}\n`);
    const site = `${id} ${path.slice(path.lastIndexOf("/") + 1)}`;
    add({
      op: "change_mapping",
      kind: "breaking",
      site,
      expected: { decision: "WARN", rules: ["mapping_without_regression"], ref: `mapping:${path}` },
      entries: changed,
    });
    add({
      op: "change_mapping_with_case",
      kind: "harmless",
      site,
      expected: pass,
      entries: changed,
      regression: [{ name: `${path} regression`, mappings: [path] }],
    });
  }

  // The package version.
  const manifest = archive.entries.find((e) => e.name === "META-INF/MANIFEST.MF");
  const mtext = manifest?.data.toString("utf8") ?? "";
  const ver = /^(Bundle-Version:\s*)(\d+)\.(\d+)\.(\d+)/m.exec(mtext);
  if (manifest && ver)
    add({
      op: "bump_version",
      kind: "harmless",
      site: id,
      expected: pass,
      entries: () =>
        replaceEntry(
          archive.entries,
          manifest.name,
          mtext.replace(ver[0], `${ver[1]}${ver[2]}.${ver[3]}.${Number(ver[4]) + 1}`),
        ),
    });
  return out;
}

// ---------------------------------------------------------------- run

const keyOf = (f: Finding, shift?: Candidate["shift"]) => {
  const line =
    f.line !== undefined && shift && f.ref === shift.ref && f.line >= shift.from ? f.line + shift.by : f.line;
  return `${f.rule}@${f.ref}@${line ?? ""}`;
};

export function runCpiCases(
  units: readonly IflowUnit[],
  ctx: CpiContext,
  per = I_PER_OPERATOR,
): CaseResult[] {
  const all: Array<{ unit: IflowUnit; c: Candidate }> = [];
  for (const unit of units) for (const c of cpiCandidates(unit)) all.push({ unit, c });
  const byOp = new Map<string, typeof all>();
  for (const x of all) byOp.set(x.c.op, [...(byOp.get(x.c.op) ?? []), x]);
  const out: CaseResult[] = [];
  for (const [op, list] of [...byOp].sort(([a], [b]) => a.localeCompare(b)))
    for (const { unit, c } of sample(list, per, op)) {
      const base = {
        id: "",
        family: "cpi" as const,
        op,
        kind: c.kind,
        source: `${unit.archive.source}/${unit.archive.path}`,
        site: c.site,
        expected: c.expected,
      };
      try {
        const model = c.entries ? parseIflowEntries(c.entries()) : unit.model;
        if (!model) throw new Error("the mutated archive no longer parses as an iFlow");
        const before = new Set(unit.baseline.map((f) => keyOf(f, c.shift)));
        const fresh = check(model, unit.model, ctx, c.prd, c.regression).filter((f) => !before.has(keyOf(f)));
        const decision = worst(fresh.map((f) => f.severity));
        const exact =
          c.kind === "harmless"
            ? fresh.length === 0
            : fresh.some(
                (f) =>
                  c.expected.rules.includes(f.rule ?? "") &&
                  f.ref === c.expected.ref &&
                  f.severity === c.expected.decision &&
                  (c.expected.line === undefined || f.line === c.expected.line),
              );
        out.push({
          ...base,
          decision,
          correct: decision === c.expected.decision,
          exact,
          found: fresh.slice(0, 4).map((f) => `${f.rule}@${f.ref}${f.line ? `:${f.line}` : ""}`),
        });
      } catch (e) {
        out.push({
          ...base,
          decision: "ERROR",
          correct: false,
          exact: false,
          found: [],
          error: (e as Error).message,
        });
      }
    }
  return out;
}

/** The rules' findings on the unmutated recipes for PRD, by rule: the false-positive review's input. */
export function baselineByRule(
  units: readonly IflowUnit[],
): Record<string, { findings: number; iflows: number }> {
  const out: Record<string, { findings: number; iflows: number }> = {};
  for (const u of units) {
    const seen = new Set<string>();
    for (const f of u.baseline) {
      const r = f.rule ?? "?";
      const e = out[r] ?? { findings: 0, iflows: 0 };
      e.findings++;
      if (!seen.has(r)) e.iflows++;
      seen.add(r);
      out[r] = e;
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}
