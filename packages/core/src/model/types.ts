/**
 * The TRiage domain model. One model for every change: a ChangeSet is an ABAP transport, an iFlow
 * package or an MTA, each carrying typed object versions. The shapes match scenario schema v2
 * (packages/evals) after defaults, so a parsed scenario landscape can be passed in as it is.
 */

export type Decision = "PASS" | "WARN" | "BLOCK";
export type Severity = "INFO" | "WARN" | "BLOCK";
export type SystemRole = "DEV" | "QAS" | "PRD" | "SBX";

/** The 14 gate checks (M1), in policy order. */
export const GATE_CHECKS = [
  "missing_dependency",
  "sequence",
  "downgrade",
  "syntax_target",
  "ddic_consistency",
  "component_level",
  "critical_object",
  "code_rules",
  "ticket_policy",
  "parallel_collision",
  "customizing_conflict",
  "incomplete_tasks",
  "deleted_referenced",
  "template_protection",
] as const;
export type GateCheckId = (typeof GATE_CHECKS)[number];
export type ModuleCheckId = "clean_core" | "cpi_rules" | "odata_contract" | "mta_diff";
export type CheckId = GateCheckId | ModuleCheckId;

export const CODE_RULES = [
  "secret",
  "select_in_loop",
  "dynamic_where",
  "native_sql",
  "commit_in_loop",
  "breakpoint",
  "rfc_no_authority",
] as const;
export type CodeRule = (typeof CODE_RULES)[number];

export type ObjectType =
  | "PROG"
  | "CLAS"
  | "INTF"
  | "FUNC"
  | "FUGR"
  | "TABL"
  | "DTEL"
  | "DOMA"
  | "TTYP"
  | "DDLS"
  | "DCLS"
  | "BDEF"
  | "SRVD"
  | "SRVB"
  | "VIEW"
  | "TRAN"
  | "MSAG"
  | "DEVC"
  | "ENHO"
  | "SICF"
  | "NROB"
  | "IFLW"
  | "VALM"
  | "MTAR"
  | "EDMX"
  // Objects real repositories hold that no check reads yet: MIME objects, XSLT transformations,
  // Web Dynpro applications and components.
  | "W3MI"
  | "XSLT"
  | "WDYA"
  | "WDYN";

export interface DdicField {
  name: string;
  rollname?: string | undefined;
  type?: string | undefined;
  length?: number | undefined;
  decimals?: number | undefined;
  key?: boolean | undefined;
}

export type DdicDef =
  | {
      kind: "table";
      tabclass?: "TRANSP" | "INTTAB" | "CLUSTER" | "POOL" | "APPEND" | undefined;
      deliveryClass?: string | undefined;
      fields: DdicField[];
      rows?: number | undefined;
    }
  | {
      kind: "dataElement";
      domain?: string | undefined;
      type?: string | undefined;
      length?: number | undefined;
      decimals?: number | undefined;
      label?: string | undefined;
    }
  | {
      kind: "domain";
      type: string;
      length: number;
      decimals?: number | undefined;
      values?: string[] | undefined;
    }
  | { kind: "tableType"; rowType: string };

export interface FuncParam {
  kind: "importing" | "exporting" | "changing" | "tables" | "raising";
  name: string;
  type?: string | undefined;
  optional?: boolean | undefined;
}

export interface ObjectAttrs {
  group?: string | undefined;
  rfc?: boolean | undefined;
  params?: FuncParam[] | undefined;
  programType?: "executable" | "include" | "module_pool" | undefined;
  languageVersion?: "standard" | "cloud" | "key_user" | undefined;
  program?: string | undefined;
  description?: string | undefined;
  [extra: string]: unknown;
}

export interface ObjectVersion {
  v: number;
  transport?: string | undefined;
  source?: string | undefined;
  files?: Record<string, string> | undefined;
  ddic?: DdicDef | undefined;
  deleted?: boolean | undefined;
  attrs?: ObjectAttrs | undefined;
  meta?: Record<string, unknown> | undefined;
}

export interface RepoObject {
  key: string;
  package: string;
  versions: ObjectVersion[];
}

export interface Task {
  id: string;
  owner: string;
  status: "modifiable" | "released";
}

export interface CustomizingEntry {
  table: string;
  key: string;
  values: Record<string, string>;
}

export interface ChangeItem {
  key: string;
  v?: number | undefined;
  op: "modify" | "delete";
}

export interface ChangeSet {
  id: string;
  kind: "transport" | "iflow" | "mta";
  description: string;
  ticket?: string | undefined;
  author: string;
  status: "modifiable" | "released";
  tasks: Task[];
  exportedAt?: string | undefined;
  sourceSystem?: string | undefined;
  sourceComponents?: Record<string, string> | undefined;
  items: ChangeItem[];
  customizing: CustomizingEntry[];
  imported: Record<string, { rc: number; at?: string | undefined }>;
  attributes: {
    urgent?: boolean | undefined;
    modificationKey?: string | undefined;
    approvedBy?: string[] | undefined;
    [extra: string]: unknown;
  };
}

export interface SystemInfo {
  sid: string;
  role: SystemRole;
  client: string;
  line: "N" | "N+1";
  components: Record<string, string>;
}

export interface SystemCustomizing extends CustomizingEntry {
  direct: boolean;
  transport?: string | undefined;
}

export interface SystemState {
  all?: number | undefined;
  objects: Record<string, number>;
  customizing: SystemCustomizing[];
  /** M6: what this stage's Cloud Integration tenant and parameter manager hold. */
  integration?: IntegrationState | undefined;
}

/** A stage's integration settings (plan P11). Keys of the per-iFlow maps are iFlow ids. */
export interface IntegrationState {
  /** The parameter manager's values for each iFlow in this environment. */
  parameters?: Record<string, Record<string, string>> | undefined;
  /** The values the tenant runs each iFlow with, as last read from it (for drift). */
  deployed?: Record<string, Record<string, string>> | undefined;
  /** The oldest adapter version the tenant supports, by `type/direction` or type. */
  adapterMinimum?: Record<string, string> | undefined;
  /** Hosts of non-production systems; a leading dot matches a domain. */
  nonProductionHosts?: string[] | undefined;
  /** Regression cases for each iFlow. */
  regressionCases?: Record<string, Array<{ name: string; mappings: string[] }>> | undefined;
}

export interface GateConfig {
  testCatalog?: Array<{ id: string; title: string; objects: string[]; covers: string[] }>;
  customerNamespace?: string | undefined;
  criticalTables?: string[] | undefined;
  criticalObjects?: Array<{ pattern: string; severity: Severity }> | undefined;
  protectedPackages?: Array<{ pattern: string; owners: string[] }> | undefined;
  ticketPattern?: string | undefined;
  minDescriptionLength?: number | undefined;
  teams?: Record<string, string[]> | undefined;
  [extra: string]: unknown;
}

export interface Landscape {
  systems: SystemInfo[];
  objects: RepoObject[];
  transports: ChangeSet[];
  state: Record<string, SystemState>;
  config: GateConfig;
}

export interface ReviewRequest {
  /** The change under review. */
  change: string;
  /** Target system SID. */
  target: string;
  /** Other transports planned for the target, in order. Defaults to the released import queue. */
  pipeline?: string[] | undefined;
  /** Transports released together with the change (planner). */
  bundle?: string[] | undefined;
}

export interface Finding {
  check: CheckId;
  rule?: string | undefined;
  severity: Severity;
  /** Object key the finding is about, e.g. CLAS:ZCL_SD_PRICING. */
  object?: string | undefined;
  /** 1-based line in the reviewed version of `object`. */
  line?: number | undefined;
  /** Related reference: the transport that ships a missing dependency, the colliding transport, ... */
  ref?: string | undefined;
  message: string;
  /** The same problem already exists in the target, so it is reported as INFO (policy v1). */
  preExisting?: boolean | undefined;
  /** Stable identity of the problem, independent of line shifts. */
  fingerprint: string;
  /** The source line or other evidence, for the UI and for citation checks. */
  excerpt?: string | undefined;
}

/** Predicted tp return code: 0 ok, 4 warnings, 8 errors (activation, generation), 12 import cancelled. */
export type ImportRc = 0 | 4 | 8 | 12;

export interface GateResult {
  policy: "v1";
  change: string;
  target: string;
  decision: Decision;
  findings: Finding[];
  rc: ImportRc;
  /** Planned import order the sequence checks used (includes the change). */
  plannedOrder: string[];
  stats: { objectsChecked: number; durationMs: number };
}
