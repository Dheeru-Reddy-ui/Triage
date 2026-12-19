/**
 * Clean-core levels (plan P10, problem 9) from SAP's Cloudification Repository. In ATC's terms a
 * released API is Level A, a classic API Level B, an internal SAP object Level C and an object SAP
 * marks not to be used Level D:
 *   A  released for ABAP Cloud
 *   B  classic API, or a deprecated API that has a successor
 *   C  internal: not released, marked not to be released, or not classified at all
 *   D  classified `noAPI` (not recommended); also any write to an SAP table, and any use of an API
 *      that isn't released from an object written in ABAP for Cloud Development
 */

export type CleanCoreLevel = "A" | "B" | "C" | "D";

export const LEVELS: readonly CleanCoreLevel[] = ["A", "B", "C", "D"];

/** Release states in the repository's two file formats (release info and classifications). */
export type CrState =
  "released" | "deprecated" | "notToBeReleased" | "notToBeReleasedStable" | "classicAPI" | "noAPI";

/** One object as the repository lists it; ingest's catalog entries have this shape. */
export interface CleanCoreEntry {
  key: string;
  state: CrState;
  successors: ReadonlyArray<{ key: string }>;
  successorConcept?: string | undefined;
}

/** The repository, looked up by TRiage object key (TABL:BSEG, DDLS:I_PRODUCT, FUNC:...). */
export interface CleanCoreCatalog {
  get(key: string): CleanCoreEntry | undefined;
  /** Commit of SAP's repository the catalog was built from, when known. */
  commit?: string | undefined;
}

/** Why a use has its level, in words a report can show. */
export type LevelReason =
  | "released"
  | "classic"
  | "deprecated"
  | "internal"
  | "not_classified"
  | "not_recommended"
  | "writes_sap_table"
  | "not_released_in_cloud";

export interface EntryLevel {
  level: CleanCoreLevel;
  state: CrState | "unknown";
  reason: LevelReason;
}

/** The level of using an SAP object, from its repository entry (none: not classified, Level C). */
export function entryLevel(entry: CleanCoreEntry | undefined): EntryLevel {
  if (!entry) return { level: "C", state: "unknown", reason: "not_classified" };
  switch (entry.state) {
    case "released":
      return { level: "A", state: entry.state, reason: "released" };
    case "classicAPI":
      return { level: "B", state: entry.state, reason: "classic" };
    case "deprecated":
      return entry.successors.length > 0 || entry.successorConcept
        ? { level: "B", state: entry.state, reason: "deprecated" }
        : { level: "C", state: entry.state, reason: "deprecated" };
    case "notToBeReleased":
    case "notToBeReleasedStable":
      return { level: "C", state: entry.state, reason: "internal" };
    case "noAPI":
      return { level: "D", state: entry.state, reason: "not_recommended" };
  }
}

/** The worse of two levels; undefined counts as no SAP object used. */
export function worse(
  a: CleanCoreLevel | undefined,
  b: CleanCoreLevel | undefined,
): CleanCoreLevel | undefined {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

export function worst(levels: Iterable<CleanCoreLevel | undefined>): CleanCoreLevel | undefined {
  let w: CleanCoreLevel | undefined;
  for (const l of levels) w = worse(w, l);
  return w;
}

/** An empty count of each level. */
export function levelCounts(): Record<CleanCoreLevel, number> {
  return { A: 0, B: 0, C: 0, D: 0 };
}

export const REASON_TEXT: Record<LevelReason, string> = {
  released: "a released API",
  classic: "a classic API",
  deprecated: "a deprecated API",
  internal: "an internal SAP object, not released",
  not_classified: "an SAP object the Cloudification Repository doesn't list, so not released",
  not_recommended: "an object SAP says not to use",
  writes_sap_table: "a write to an SAP table",
  not_released_in_cloud: "an API that isn't released, used from an ABAP Cloud object",
};
