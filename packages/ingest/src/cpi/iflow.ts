import { createHash } from "node:crypto";
import type {
  IflowAdapter,
  IflowModel,
  IflowProcess,
  IflowScript,
  IflowStep,
  SecurityRef,
  ValueMappingModel,
} from "@triage/core";
import { XMLParser } from "fast-xml-parser";
import { readZip, type ZipEntry, type ZipLimits } from "./zip";

/**
 * Parses an SAP Cloud Integration iFlow archive: the BPMN model (`*.iflw`), its externalized
 * parameters (`parameters.prop`, `parameters.propdef`), scripts, mappings and the bundle manifest.
 * The model keeps every adapter and step property, so the CPI rules (M6) can read what they need. Its
 * types live in `@triage/core`, which the rules are part of.
 */

export type {
  IflowAdapter,
  IflowLoop,
  IflowModel,
  IflowProcess,
  IflowScript,
  IflowStep,
  SecurityRef,
  ValueMappingModel,
} from "@triage/core";

const REPEATED = new Set([
  "property",
  "participant",
  "messageFlow",
  "process",
  "callActivity",
  "serviceTask",
  "exclusiveGateway",
  "parallelGateway",
  "startEvent",
  "endEvent",
  "intermediateCatchEvent",
  "intermediateThrowEvent",
  "subProcess",
  "sequenceFlow",
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => REPEATED.has(name),
});

type Node = Record<string, unknown>;
const node = (v: unknown): Node => (v && typeof v === "object" && !Array.isArray(v) ? (v as Node) : {});
const list = (v: unknown): Node[] => (Array.isArray(v) ? v.map(node) : v ? [node(v)] : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** `<ifl:property><key>k</key><value>v</value></ifl:property>` pairs of an element. */
function props(el: Node): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of list(node(el.extensionElements).property)) {
    const key = str(p.key);
    if (key !== "") out[key] = str(p.value);
  }
  return out;
}

/** Java .properties: `key=value` or `key: value`, `#`/`!` comments, `\` escapes and continuations. */
export function parseProperties(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = (lines[i] as string).replace(/^\s+/, "");
    if (line === "" || line.startsWith("#") || line.startsWith("!")) continue;
    while (/(^|[^\\])(\\\\)*\\$/.test(line) && i + 1 < lines.length) {
      line = line.slice(0, -1) + (lines[++i] as string).replace(/^\s+/, "");
    }
    let k = 0;
    while (k < line.length && !"=: \t".includes(line[k] as string)) k += line[k] === "\\" ? 2 : 1;
    const key = line.slice(0, k);
    let rest = line.slice(k).replace(/^\s*[=:]?\s*/, "");
    rest = rest.replace(/\s+$/, "");
    out[unescapeProperty(key)] = unescapeProperty(rest);
  }
  return out;
}

function unescapeProperty(s: string): string {
  return s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, e: string) => {
    if (e.length === 5) return String.fromCharCode(Number.parseInt(e.slice(1), 16));
    return e === "t" ? "\t" : e === "n" ? "\n" : e === "r" ? "\r" : e === "f" ? "\f" : e;
  });
}

/** MANIFEST.MF headers; continuation lines start with one space. */
export function parseManifest(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let last = "";
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    if (raw.startsWith(" ") && last !== "") {
      out[last] += raw.slice(1);
      continue;
    }
    const i = raw.indexOf(":");
    if (i <= 0) continue;
    last = raw.slice(0, i).trim();
    out[last] = raw.slice(i + 1).trim();
  }
  return out;
}

const SECURITY_KEY = /credential|alias|keystore|oauth|pgp|certificate|password|secret|token/i;
const NOT_SECURITY = /^(credentialType|authenticationMethod|senderAuthType|.*Enabled|.*Type)$/;
const PARAM = /\{\{([^{}]+)\}\}/g;
const STEP_ELEMENTS = [
  "callActivity",
  "serviceTask",
  "exclusiveGateway",
  "parallelGateway",
  "startEvent",
  "endEvent",
  "intermediateCatchEvent",
  "intermediateThrowEvent",
  "subProcess",
] as const;

function addressOf(p: Record<string, string>): string | undefined {
  for (const k of ["address", "Address", "urlPath", "host", "Host", "path", "queueName", "fileName"]) {
    const v = p[k];
    if (v) return v;
  }
  return undefined;
}

/** Text of an element that may carry attributes (`{ "#text": … }`) or none (a plain string). */
const text = (v: unknown): string => (typeof v === "string" ? v : str(node(v)["#text"]));

/** A looping process call's `standardLoopCharacteristics`: its maximum and condition. */
function loopOf(el: Node): IflowStep["loop"] {
  if (!("standardLoopCharacteristics" in el)) return undefined;
  const loop = node(el.standardLoopCharacteristics);
  const max = str(loop["@_loopMaximum"]);
  const condition = text(loop.loopCondition).trim();
  return {
    maximum: /^\d+$/.test(max) ? Number(max) : undefined,
    condition: condition === "" ? undefined : condition,
  };
}

function stepsOf(proc: Node, procName: string, out: IflowStep[]): void {
  for (const element of STEP_ELEMENTS) {
    for (const el of list(proc[element])) {
      const properties = props(el);
      const loop = loopOf(el);
      out.push({
        id: str(el["@_id"]),
        name: str(el["@_name"]),
        element,
        process: procName,
        activityType: properties.activityType || undefined,
        properties,
        ...(loop ? { loop } : {}),
      });
      // Exception subprocesses hold steps of their own.
      if (element === "subProcess") stepsOf(el, procName, out);
    }
  }
}

/** Parses the BPMN model of an iFlow. */
export function parseIflowXml(
  xml: string,
  file = "model.iflw",
): Omit<
  IflowModel,
  "id" | "name" | "version" | "scripts" | "mappings" | "resources" | "hashes" | "parameters"
> {
  const doc = node(parser.parse(xml.replace(/^﻿/, "")));
  const defs = node(doc.definitions);
  const collab = node(Array.isArray(defs.collaboration) ? defs.collaboration[0] : defs.collaboration);
  const participants = new Map(
    list(collab.participant).map((p) => [str(p["@_id"]), { name: str(p["@_name"]), type: str(p["@_type"]) }]),
  );

  const adapters: IflowAdapter[] = [];
  for (const mf of list(collab.messageFlow)) {
    const p = props(mf);
    const source = participants.get(str(mf["@_sourceRef"]));
    const target = participants.get(str(mf["@_targetRef"]));
    const dir = (p.Direction ?? "").toLowerCase();
    const direction: "sender" | "receiver" =
      dir === "sender" || dir === "receiver"
        ? dir
        : source?.type === "EndpointSender"
          ? "sender"
          : "receiver";
    adapters.push({
      id: str(mf["@_id"]),
      name: str(mf["@_name"]),
      direction,
      type: p.ComponentType ?? str(mf["@_name"]),
      participant: (direction === "sender" ? source?.name : target?.name) ?? "",
      properties: p,
      address: addressOf(p),
    });
  }

  const steps: IflowStep[] = [];
  const procs = list(defs.process).map((proc) => {
    const id = str(proc["@_id"]);
    const name = str(proc["@_name"]) || id;
    stepsOf(proc, name, steps);
    return { id, name };
  });
  // Every process has a participant, local ones too: a local process is one a process call names.
  const called = new Set(steps.map((s) => s.properties.processId).filter((p): p is string => !!p));
  const processes: IflowProcess[] = procs.map((p) => ({ ...p, main: !called.has(p.id) }));

  const properties = props(collab);
  const refs = new Set<string>();
  const securityRefs: SecurityRef[] = [];
  const scan = (where: string, p: Record<string, string>) => {
    for (const [k, v] of Object.entries(p)) {
      for (const m of v.matchAll(PARAM)) refs.add((m[1] as string).trim());
      if (v !== "" && SECURITY_KEY.test(k) && !NOT_SECURITY.test(k))
        securityRefs.push({ key: k, name: v, where });
    }
  };
  scan("integrationFlow", properties);
  for (const a of adapters) scan(a.id, a.properties);
  for (const s of steps) scan(s.id, s.properties);

  return { file, properties, adapters, steps, processes, parameterRefs: [...refs].sort(), securityRefs };
}

/** Parses an iFlow archive already read into entries. Returns undefined when it holds no `.iflw`. */
export function parseIflowEntries(entries: ZipEntry[]): IflowModel | undefined {
  const byName = new Map(entries.map((e) => [e.name, e]));
  const bpmn = entries.filter((e) => e.name.endsWith(".iflw")).sort((a, b) => (a.name < b.name ? -1 : 1))[0];
  if (!bpmn) return undefined;
  const textOf = (e: ZipEntry | undefined) => (e ? e.data.toString("utf8") : "");
  const manifest = parseManifest(textOf(byName.get("META-INF/MANIFEST.MF")));
  const meta = parseProperties(textOf(entries.find((e) => e.name.endsWith("metainfo.prop"))));
  const params = parseProperties(textOf(entries.find((e) => e.name.endsWith("parameters.prop"))));
  const model = parseIflowXml(bpmn.data.toString("utf8"), bpmn.name);
  const base = bpmn.name.slice(bpmn.name.lastIndexOf("/") + 1).replace(/\.iflw$/, "");

  const scripts: IflowScript[] = [];
  const mappings: string[] = [];
  const resources: string[] = [];
  const hashes: Record<string, string> = {};
  for (const e of entries) {
    const n = e.name;
    if (
      n === bpmn.name ||
      n.startsWith("META-INF/") ||
      /(^|\/)(metainfo\.prop|parameters\.prop|parameters\.propdef|\.project)$/.test(n)
    )
      continue;
    hashes[n] = createHash("sha256").update(e.data).digest("hex").slice(0, 16);
    if (/\.(groovy|gsh)$/i.test(n))
      scripts.push({ path: n, language: "groovy", source: e.data.toString("utf8") });
    else if (/\.js$/i.test(n))
      scripts.push({ path: n, language: "javascript", source: e.data.toString("utf8") });
    else if (/\.(mmap|xsl|xslt|opmap)$/i.test(n)) mappings.push(n);
    else resources.push(n);
  }
  const symbolic = (manifest["Bundle-SymbolicName"] ?? "").split(";")[0]?.trim() || base;
  return {
    id: symbolic,
    name: manifest["Bundle-Name"] || symbolic,
    version: manifest["Bundle-Version"] ?? "1.0.0",
    description: meta.description || undefined,
    ...model,
    scripts: scripts.sort((a, b) => (a.path < b.path ? -1 : 1)),
    mappings: mappings.sort(),
    resources: resources.sort(),
    hashes: Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => (a < b ? -1 : 1))),
    parameters: params,
  };
}

export interface ArchiveContents {
  iflows: IflowModel[];
  valueMappings: ValueMappingModel[];
  /** Archives (or archive entries) that hold no integration artifact we read, and ones that failed. */
  skipped: Array<{ path: string; reason: string }>;
}

const isZip = (b: Buffer) => b.length >= 4 && b.readUInt32LE(0) === 0x04034b50;

function valueMapping(entries: ZipEntry[]): ValueMappingModel | undefined {
  const vm = entries.find((e) => e.name.endsWith("value_mapping.xml"));
  if (!vm) return undefined;
  const manifest = parseManifest(
    entries.find((e) => e.name === "META-INF/MANIFEST.MF")?.data.toString("utf8") ?? "",
  );
  const id = (manifest["Bundle-SymbolicName"] ?? "").split(";")[0]?.trim() || "value_mapping";
  return {
    id,
    name: manifest["Bundle-Name"] || id,
    version: manifest["Bundle-Version"] ?? "1.0.0",
    groups: (vm.data.toString("utf8").match(/<group\b/g) ?? []).length,
  };
}

/**
 * Reads an archive: an iFlow, a value mapping, or a content package export whose `<id>_content`
 * entries are the archives of its artifacts (one level of nesting).
 */
export function parseArchive(buf: Buffer, path: string, limits?: ZipLimits): ArchiveContents {
  const out: ArchiveContents = { iflows: [], valueMappings: [], skipped: [] };
  const read = (entries: ZipEntry[]): boolean => {
    const iflow = parseIflowEntries(entries);
    if (iflow) {
      out.iflows.push(iflow);
      return true;
    }
    const vm = valueMapping(entries);
    if (vm) {
      out.valueMappings.push(vm);
      return true;
    }
    return false;
  };
  let entries: ZipEntry[];
  try {
    entries = readZip(buf, limits);
  } catch (e) {
    out.skipped.push({ path, reason: (e as Error).message });
    return out;
  }
  if (read(entries)) return out;
  const nested = entries.filter((e) => isZip(e.data));
  for (const z of nested) {
    const where = `${path}!${z.name}`;
    try {
      if (!read(readZip(z.data, limits)))
        out.skipped.push({ path: where, reason: "no integration artifact inside" });
    } catch (e) {
      out.skipped.push({ path: where, reason: (e as Error).message });
    }
  }
  if (nested.length === 0) out.skipped.push({ path, reason: "no integration artifact inside" });
  return out;
}
