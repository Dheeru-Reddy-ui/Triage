/**
 * SAP's Cloudification Repository (github.com/SAP/abap-atc-cr-cv-s4hc): which SAP objects are released
 * APIs, classic APIs or not to be used, with their successors. The catalog maps TRiage object keys
 * to an entry and a clean-core level:
 *   A released API (ABAP Cloud) · B classic API, or a deprecated API that has a successor
 *   C internal SAP object: not released, not classified, or marked not to be released
 *   D classified `noAPI`: do not use
 */

export type CrState =
  "released" | "deprecated" | "notToBeReleased" | "notToBeReleasedStable" | "classicAPI" | "noAPI";

export type CleanCoreLevel = "A" | "B" | "C" | "D";

export interface CrObjectRef {
  /** TRiage object key, e.g. CLAS:CL_ABAP_TYPEDESCR, DDLS:I_PRODUCT, FUNC:BAPI_USER_GET_DETAIL. */
  key: string;
  tadir: string;
}

export interface CrEntry extends CrObjectRef {
  state: CrState;
  softwareComponent: string;
  applicationComponent: string;
  successors: CrObjectRef[];
  successorConcept?: string | undefined;
  labels?: string[] | undefined;
  /** Which file the entry came from: release info (private cloud / on-premise) or classifications. */
  source: "releaseInfo" | "classifications";
}

export interface CrCatalog {
  format: 1;
  /** Commit of the repository the catalog was built from. */
  commit: string;
  files: string[];
  entries: CrEntry[];
}

type Raw = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** CR object types → TRiage object types. CDS entities (CDS_STOB) are DDLS. */
const TYPE_MAP: Record<string, string> = { CDS_STOB: "DDLS", BADI_DEF: "BADI" };

export function crKey(objectType: string, objectKey: string): string {
  return `${TYPE_MAP[objectType] ?? objectType}:${objectKey.toUpperCase()}`;
}

function ref(r: Raw): CrObjectRef {
  return {
    key: crKey(str(r.objectType), str(r.objectKey)),
    tadir: `${str(r.tadirObject)}:${str(r.tadirObjName).toUpperCase()}`,
  };
}

const STATES = new Set<CrState>([
  "released",
  "deprecated",
  "notToBeReleased",
  "notToBeReleasedStable",
  "classicAPI",
  "noAPI",
]);

/** Entries of one repository file, either format (objectReleaseInfo or objectClassifications). */
export function parseCrFile(json: string, source: CrEntry["source"]): CrEntry[] {
  const doc = JSON.parse(json.replace(/^﻿/, "")) as Raw;
  const raw = (doc.objectReleaseInfo ?? doc.objectClassifications) as Raw[] | undefined;
  if (!Array.isArray(raw)) throw new Error("not a Cloudification Repository file");
  const out: CrEntry[] = [];
  for (const r of raw) {
    const state = str(r.state) as CrState;
    if (!STATES.has(state)) continue;
    const e: CrEntry = {
      ...ref(r),
      state,
      softwareComponent: str(r.softwareComponent),
      applicationComponent: str(r.applicationComponent),
      successors: Array.isArray(r.successors) ? (r.successors as Raw[]).map(ref) : [],
      source,
    };
    const concept = str(r.successorConceptName);
    if (concept) e.successorConcept = concept;
    if (Array.isArray(r.labels)) e.labels = (r.labels as unknown[]).map(String);
    out.push(e);
  }
  return out;
}

export interface CrIndex {
  get(key: string): CrEntry | undefined;
  size: number;
}

/** Release info wins over classifications for an object listed in both. */
export function indexCatalog(cat: CrCatalog): CrIndex {
  const map = new Map<string, CrEntry>();
  for (const e of cat.entries) {
    const cur = map.get(e.key);
    if (!cur || (cur.source === "classifications" && e.source === "releaseInfo")) map.set(e.key, e);
  }
  // CDS entities are also found by their DDL source name.
  for (const e of cat.entries) if (e.tadir.startsWith("DDLS:") && !map.has(e.tadir)) map.set(e.tadir, e);
  return { get: (k) => map.get(k.toUpperCase()), size: map.size };
}

export interface LevelResult {
  level: CleanCoreLevel;
  state: CrState | "unknown";
  successors: CrObjectRef[];
}

/** Clean-core level of using an SAP object. Customer objects are not SAP objects: ask only for SAP ones. */
export function levelOf(index: CrIndex, key: string): LevelResult {
  const e = index.get(key);
  if (!e) return { level: "C", state: "unknown", successors: [] };
  switch (e.state) {
    case "released":
      return { level: "A", state: e.state, successors: [] };
    case "classicAPI":
      return { level: "B", state: e.state, successors: e.successors };
    case "deprecated":
      return {
        level: e.successors.length > 0 || e.successorConcept ? "B" : "C",
        state: e.state,
        successors: e.successors,
      };
    case "notToBeReleased":
    case "notToBeReleasedStable":
      return { level: "C", state: e.state, successors: e.successors };
    case "noAPI":
      return { level: "D", state: e.state, successors: e.successors };
  }
}

export interface CrChange {
  key: string;
  from?: CrState | undefined;
  to?: CrState | undefined;
  successorsChanged?: boolean | undefined;
}

/** What changed between two catalogs: added, removed and re-classified objects, new successors. */
export function diffCatalogs(before: CrCatalog, after: CrCatalog): CrChange[] {
  const a = new Map<string, CrEntry>();
  const b = new Map<string, CrEntry>();
  for (const e of before.entries) a.set(`${e.source}|${e.key}`, e);
  for (const e of after.entries) b.set(`${e.source}|${e.key}`, e);
  const out: CrChange[] = [];
  const succ = (e: CrEntry) =>
    e.successors
      .map((s) => s.key)
      .sort()
      .join(",") + (e.successorConcept ?? "");
  for (const [id, e] of b) {
    const old = a.get(id);
    if (!old) out.push({ key: e.key, to: e.state });
    else if (old.state !== e.state)
      out.push({
        key: e.key,
        from: old.state,
        to: e.state,
        successorsChanged: succ(old) !== succ(e) || undefined,
      });
    else if (succ(old) !== succ(e))
      out.push({ key: e.key, from: old.state, to: e.state, successorsChanged: true });
  }
  for (const [id, e] of a) if (!b.has(id)) out.push({ key: e.key, from: e.state });
  return out.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
}
