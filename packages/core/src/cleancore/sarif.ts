import type { CleanCoreUse, ObjectCleanCore } from "./advisor";
import { type CleanCoreLevel, type LevelReason, REASON_TEXT } from "./levels";

/**
 * SARIF 2.1.0 for the clean-core advisor (plan P10): one result per use of an SAP object below
 * Level A, so code scanning tools, CI and editors read TRiage's levels like any linter's.
 */

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: SarifRun[];
}

interface SarifRun {
  tool: { driver: SarifDriver };
  results: SarifResult[];
  properties?: Record<string, unknown>;
}

interface SarifDriver {
  name: string;
  version: string;
  rules: SarifRule[];
}

interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  fullDescription: { text: string };
  defaultConfiguration: { level: SarifLevel };
  properties: { level: CleanCoreLevel; tags: string[] };
}

type SarifLevel = "error" | "warning" | "note";

interface SarifResult {
  ruleId: string;
  ruleIndex: number;
  level: SarifLevel;
  message: { text: string };
  locations: Array<{
    physicalLocation: {
      artifactLocation: { uri: string };
      region?: { startLine: number };
    };
    logicalLocations: Array<{ name: string; kind: string; fullyQualifiedName: string }>;
  }>;
  partialFingerprints: { triageUse: string };
  properties: {
    level: CleanCoreLevel;
    sapObject: string;
    state: string;
    successors: string[];
    successorConcept?: string | undefined;
  };
}

const SARIF_LEVEL: Record<CleanCoreLevel, SarifLevel | undefined> = {
  A: undefined,
  B: "note",
  C: "warning",
  D: "error",
};

interface RuleDef {
  id: string;
  name: string;
  level: CleanCoreLevel;
  reason: LevelReason;
  full: string;
}

/** One rule per reason a use falls below Level A. */
const RULES: RuleDef[] = [
  {
    id: "TRIAGE-CC-B1",
    name: "ClassicApi",
    level: "B",
    reason: "classic",
    full: "Uses a classic API: upgrade-stable in practice, but not released for ABAP Cloud.",
  },
  {
    id: "TRIAGE-CC-B2",
    name: "DeprecatedApiWithSuccessor",
    level: "B",
    reason: "deprecated",
    full: "Uses a deprecated API that has a successor: move to the successor.",
  },
  {
    id: "TRIAGE-CC-C1",
    name: "InternalObject",
    level: "C",
    reason: "internal",
    full: "Uses an internal SAP object that SAP doesn't release: it may change in any upgrade.",
  },
  {
    id: "TRIAGE-CC-C2",
    name: "UnclassifiedObject",
    level: "C",
    reason: "not_classified",
    full: "Uses an SAP object the Cloudification Repository doesn't list, so it isn't released.",
  },
  {
    id: "TRIAGE-CC-C3",
    name: "DeprecatedApi",
    level: "C",
    reason: "deprecated",
    full: "Uses a deprecated API that has no successor.",
  },
  {
    id: "TRIAGE-CC-D1",
    name: "NotRecommendedObject",
    level: "D",
    reason: "not_recommended",
    full: "Uses an object SAP classifies as noAPI: not to be used.",
  },
  {
    id: "TRIAGE-CC-D2",
    name: "WriteToSapTable",
    level: "D",
    reason: "writes_sap_table",
    full: "Writes to an SAP table directly instead of through a released API.",
  },
  {
    id: "TRIAGE-CC-D3",
    name: "NotReleasedInAbapCloud",
    level: "D",
    reason: "not_released_in_cloud",
    full: "An object in ABAP for Cloud Development uses an API that isn't released.",
  },
];

function ruleOf(u: Pick<CleanCoreUse, "level" | "reason">): number {
  return RULES.findIndex((r) => r.level === u.level && r.reason === u.reason);
}

export interface SarifOptions {
  /** TRiage's version, for the tool's driver. */
  version: string;
  /** Where an object's file is in a repository (abapGit layout by default). */
  uri?: ((key: string, file: string | undefined) => string) | undefined;
  /** Commit of SAP's Cloudification Repository the levels come from. */
  catalogCommit?: string | undefined;
}

/** The abapGit file of an object: src/zcl_x.clas.abap, src/zr_x.prog.abap. */
export function abapGitUri(key: string, file: string | undefined): string {
  if (file) return `src/${file}`;
  const type = key.slice(0, 4).toLowerCase();
  const name = key.slice(5).toLowerCase().replace(/\//g, "#");
  return `src/${name}.${type}.abap`;
}

export function cleanCoreSarif(objects: ObjectCleanCore[], o: SarifOptions): SarifLog {
  const uri = o.uri ?? abapGitUri;
  const results: SarifResult[] = [];
  for (const obj of objects)
    for (const u of obj.uses) {
      const level = SARIF_LEVEL[u.level];
      const ruleIndex = ruleOf(u);
      if (!level || ruleIndex < 0) continue;
      const rule = RULES[ruleIndex] as RuleDef;
      const succ = u.successors.length > 0 ? ` Successor: ${u.successors.join(", ")}.` : "";
      const concept = u.successorConcept ? ` Successor concept: ${u.successorConcept}.` : "";
      results.push({
        ruleId: rule.id,
        ruleIndex,
        level,
        message: {
          text: `Level ${u.level}: ${u.name} (${u.object}) is ${REASON_TEXT[u.reason]}.${succ}${concept}`,
        },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: uri(obj.key, u.file) },
              ...(u.line > 0 ? { region: { startLine: u.line } } : {}),
            },
            logicalLocations: [{ name: obj.key.slice(5), kind: "module", fullyQualifiedName: obj.key }],
          },
        ],
        partialFingerprints: { triageUse: `${obj.key}|${u.object}|${u.write ? "w" : "r"}` },
        properties: {
          level: u.level,
          sapObject: u.object,
          state: u.state,
          successors: u.successors,
          ...(u.successorConcept ? { successorConcept: u.successorConcept } : {}),
        },
      });
    }
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "TRiage clean core",
            version: o.version,
            rules: RULES.map((r) => ({
              id: r.id,
              name: r.name,
              shortDescription: { text: `Level ${r.level}: ${REASON_TEXT[r.reason]}` },
              fullDescription: { text: r.full },
              defaultConfiguration: { level: SARIF_LEVEL[r.level] as SarifLevel },
              properties: { level: r.level, tags: ["clean-core", `level-${r.level.toLowerCase()}`] },
            })),
          },
        },
        results,
        properties: {
          cloudificationRepository: {
            url: "https://github.com/SAP/abap-atc-cr-cv-s4hc",
            ...(o.catalogCommit ? { commit: o.catalogCommit } : {}),
          },
        },
      },
    ],
  };
}
