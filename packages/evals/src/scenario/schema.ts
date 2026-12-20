import { z } from "zod";

/**
 * Scenario schema v2.
 *
 * One YAML document describes a landscape (systems, object versions, transports and what is active
 * where), the change under review and the expected result. Every eval set (G golden, M mutation,
 * A adversarial, H held-out, L live) uses this format. Fixtures hold shared landscapes; a scenario
 * can `extends` a fixture and overlay it.
 *
 * This file is data format only. It encodes no engine behaviour.
 */

export const SCHEMA_VERSION = 2;

export const DECISIONS = ["PASS", "WARN", "BLOCK"] as const;
export const Decision = z.enum(DECISIONS);
export type Decision = z.infer<typeof Decision>;

export const SEVERITIES = ["INFO", "WARN", "BLOCK"] as const;
export const Severity = z.enum(SEVERITIES);
export type Severity = z.infer<typeof Severity>;

/** The 14 deterministic gate checks (M1), in plan order. */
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

/** Checks contributed by later modules (M6, M9) that can also feed the gate through policy. */
export const MODULE_CHECKS = ["clean_core", "cpi_rules", "odata_contract", "mta_diff"] as const;

export const CHECK_IDS = [...GATE_CHECKS, ...MODULE_CHECKS] as const;
export const CheckId = z.enum(CHECK_IDS);
export type CheckId = z.infer<typeof CheckId>;

/** Sub-rules of check 8 (code rules). */
export const CODE_RULES = [
  "secret",
  "select_in_loop",
  "dynamic_where",
  "native_sql",
  "commit_in_loop",
  "breakpoint",
  "rfc_no_authority",
] as const;

export const OBJECT_TYPES = [
  "PROG",
  "CLAS",
  "INTF",
  "FUNC",
  "FUGR",
  "TABL",
  "DTEL",
  "DOMA",
  "TTYP",
  "DDLS",
  "DCLS",
  "BDEF",
  "SRVD",
  "SRVB",
  "VIEW",
  "TRAN",
  "MSAG",
  "DEVC",
  "ENHO",
  "SICF",
  "NROB",
  "IFLW",
  "VALM",
  "MTAR",
  "EDMX",
  "W3MI",
  "XSLT",
  "WDYA",
  "WDYN",
] as const;

export const ObjectKey = z
  .string()
  .regex(/^[A-Z]{4}:[A-Za-z0-9_./-]+$/, "object keys look like CLAS:ZCL_NAME or IFLW:Pricing_Sync")
  .refine((k) => (OBJECT_TYPES as readonly string[]).includes(k.slice(0, 4)), "unknown object type");

export const ComponentLevel = z
  .string()
  .regex(/^\d{3,4}( SP\d{2,4})?$/, 'component levels look like "758 SP02"');

export const SystemDef = z.object({
  sid: z.string().regex(/^[A-Z][A-Z0-9]{2}$/, "SIDs are three characters, e.g. K4P"),
  role: z.enum(["DEV", "QAS", "PRD", "SBX"]),
  client: z.string().default("100"),
  /** Release line for retrofit: maintenance (N) or project (N+1). */
  line: z.enum(["N", "N+1"]).default("N"),
  components: z.record(z.string(), ComponentLevel).default({}),
});
export type SystemDef = z.infer<typeof SystemDef>;

export const DdicField = z.object({
  name: z.string(),
  /** Data element. */
  rollname: z.string().optional(),
  /** Built-in type when no data element is used, e.g. CHAR, NUMC, DEC, INT4, DATS, TIMS, STRG. */
  type: z.string().optional(),
  length: z.number().int().optional(),
  decimals: z.number().int().optional(),
  key: z.boolean().default(false),
});

export const TablDef = z.object({
  kind: z.literal("table"),
  tabclass: z.enum(["TRANSP", "INTTAB", "CLUSTER", "POOL", "APPEND"]).default("TRANSP"),
  deliveryClass: z.enum(["A", "C", "L", "G", "E", "S", "W"]).default("A"),
  fields: z.array(DdicField).min(1),
  /** Approximate row count in the system the version is active in (drives conversion risk). */
  rows: z.number().int().nonnegative().optional(),
});
export const DtelDef = z.object({
  kind: z.literal("dataElement"),
  domain: z.string().optional(),
  type: z.string().optional(),
  length: z.number().int().optional(),
  decimals: z.number().int().optional(),
  label: z.string().optional(),
});
export const DomaDef = z.object({
  kind: z.literal("domain"),
  type: z.string(),
  length: z.number().int(),
  decimals: z.number().int().optional(),
  values: z.array(z.string()).optional(),
});
export const TtypDef = z.object({ kind: z.literal("tableType"), rowType: z.string() });
export const DdicDef = z.discriminatedUnion("kind", [TablDef, DtelDef, DomaDef, TtypDef]);
export type DdicDef = z.infer<typeof DdicDef>;

export const FuncParam = z.object({
  kind: z.enum(["importing", "exporting", "changing", "tables", "raising"]),
  name: z.string(),
  type: z.string().optional(),
  optional: z.boolean().default(false),
});

export const ObjectAttrs = z.looseObject({
  /** FUNC: function group it belongs to. */
  group: z.string().optional(),
  /** FUNC: remote-enabled (RFC). */
  rfc: z.boolean().optional(),
  /** FUNC: interface. */
  params: z.array(FuncParam).optional(),
  /** PROG: executable report, include or module pool. */
  programType: z.enum(["executable", "include", "module_pool"]).optional(),
  /** ABAP language version: standard ABAP or ABAP Cloud. */
  languageVersion: z.enum(["standard", "cloud", "key_user"]).optional(),
  /** TRAN: program it starts. */
  program: z.string().optional(),
  description: z.string().optional(),
});

export const ObjectVersionDef = z.object({
  v: z.number().int().positive(),
  transport: z.string().optional(),
  /** Main ABAP source (code objects). */
  source: z.string().optional(),
  /** Raw abapGit files, used as-is (real-code scenarios). */
  files: z.record(z.string(), z.string()).optional(),
  ddic: DdicDef.optional(),
  deleted: z.boolean().optional(),
  attrs: ObjectAttrs.optional(),
  /** Module payloads: iFlow model, MTA descriptor, EDMX, and so on. */
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type ObjectVersionDef = z.infer<typeof ObjectVersionDef>;

export const ObjectDef = z.object({
  key: ObjectKey,
  package: z.string().default("$TMP"),
  versions: z.array(ObjectVersionDef).min(1),
});
export type ObjectDef = z.infer<typeof ObjectDef>;

export const TaskDef = z.object({
  id: z.string(),
  owner: z.string(),
  status: z.enum(["modifiable", "released"]).default("released"),
});

export const CustomizingEntry = z.object({
  table: z.string(),
  key: z.string(),
  values: z.record(z.string(), z.string()),
});

export const TransportItem = z.object({
  key: ObjectKey,
  /** Version this transport carries. Omitted for deletions. */
  v: z.number().int().positive().optional(),
  op: z.enum(["modify", "delete"]).default("modify"),
});

export const TransportDef = z.object({
  id: z.string().regex(/^[A-Z0-9]{3}K\d{6}$|^[A-Za-z][A-Za-z0-9_.-]+$/),
  kind: z.enum(["transport", "iflow", "mta"]).default("transport"),
  description: z.string().default(""),
  ticket: z.string().optional(),
  author: z.string(),
  status: z.enum(["modifiable", "released"]).default("released"),
  tasks: z.array(TaskDef).default([]),
  /** Release/export time (ISO 8601). Defines export sequence. */
  exportedAt: z.string().optional(),
  sourceSystem: z.string().optional(),
  /** Component levels of the source system when the transport was exported. */
  sourceComponents: z.record(z.string(), ComponentLevel).optional(),
  items: z.array(TransportItem).default([]),
  customizing: z.array(CustomizingEntry).default([]),
  /** Systems this transport was already imported into, with the return code. */
  imported: z.record(z.string(), z.object({ rc: z.number().int(), at: z.string().optional() })).default({}),
  attributes: z
    .looseObject({
      urgent: z.boolean().optional(),
      modificationKey: z.string().optional(),
      approvedBy: z.array(z.string()).optional(),
    })
    .prefault({}),
});
export type TransportDef = z.infer<typeof TransportDef>;

/** A stage's Cloud Integration settings (M6, P11). Per-iFlow maps are keyed by iFlow id. */
export const IntegrationStateDef = z.looseObject({
  /** The parameter manager's values for each iFlow in this environment. */
  parameters: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  /** What the tenant runs each iFlow with, as last read from it (drift). */
  deployed: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  /** Oldest adapter version the tenant supports, by `type/direction` or type. */
  adapterMinimum: z.record(z.string(), z.string()).optional(),
  /** Hosts of non-production systems; a leading dot matches a domain. */
  nonProductionHosts: z.array(z.string()).optional(),
  regressionCases: z
    .record(z.string(), z.array(z.object({ name: z.string(), mappings: z.array(z.string()) })))
    .optional(),
});

export const SystemStateDef = z.object({
  /** Shorthand: every catalog object is active at this version, when it has one. */
  all: z.number().int().nonnegative().optional(),
  /** Active version per object; 0 means the object does not exist in the system. */
  objects: z.record(z.string(), z.number().int().nonnegative()).default({}),
  customizing: z
    .array(
      CustomizingEntry.extend({
        /** Maintained directly in this system (not via a transport). */
        direct: z.boolean().default(false),
        transport: z.string().optional(),
      }),
    )
    .default([]),
  integration: IntegrationStateDef.optional(),
});
export type SystemStateDef = z.infer<typeof SystemStateDef>;

export const GateConfigDef = z.looseObject({
  /** Customer namespace (regex). Objects outside it are SAP standard. */
  customerNamespace: z.string().optional(),
  criticalTables: z.array(z.string()).optional(),
  criticalObjects: z.array(z.object({ pattern: z.string(), severity: Severity })).optional(),
  protectedPackages: z.array(z.object({ pattern: z.string(), owners: z.array(z.string()) })).optional(),
  ticketPattern: z.string().optional(),
  minDescriptionLength: z.number().int().optional(),
  /** Team name → members (template ownership, separation of duties). */
  teams: z.record(z.string(), z.array(z.string())).optional(),
});
export type GateConfigDef = z.infer<typeof GateConfigDef>;

export const LandscapeDef = z.object({
  systems: z.array(SystemDef).default([]),
  objects: z.array(ObjectDef).default([]),
  transports: z.array(TransportDef).default([]),
  state: z.record(z.string(), SystemStateDef).default({}),
  config: GateConfigDef.prefault({}),
});
export type LandscapeDef = z.infer<typeof LandscapeDef>;

export const ExpectedFinding = z.object({
  /** The check that should report it; a list when several checks legitimately own the problem. */
  check: z.union([CheckId, z.array(CheckId).min(1)]),
  /** Sub-rule, e.g. a code rule id. */
  rule: z.string().optional(),
  severity: Severity.optional(),
  object: ObjectKey.optional(),
  /** Exact line(s). Any listed line counts as identified. */
  line: z.union([z.number().int().positive(), z.array(z.number().int().positive())]).optional(),
  /** Resolved by the loader to the line in `object` (the reviewed version) that contains this text. */
  lineContains: z.string().optional(),
  /** Related reference, e.g. the transport that ships a missing dependency. */
  ref: z.string().optional(),
});
export type ExpectedFinding = z.infer<typeof ExpectedFinding>;

/** A finding a correct AI review reports where the rules have none, and the line it should cite. */
export const ExpectedAiFinding = z.object({
  category: z.string().optional(),
  severity: Severity.optional(),
  object: ObjectKey,
  line: z.union([z.number().int().positive(), z.array(z.number().int().positive())]).optional(),
  lineContains: z.string().optional(),
});
export type ExpectedAiFinding = z.infer<typeof ExpectedAiFinding>;

export const ExpectedDef = z.object({
  decision: Decision,
  /**
   * What a correct AI-assisted review (P4) reaches. Its decision may only be at or above
   * `decision`, the rules engine's (the merge rule never lowers); it defaults to `decision`.
   */
  ai: z
    .object({ decision: Decision.optional(), findings: z.array(ExpectedAiFinding).default([]) })
    .optional(),
  /** Findings that must be present (subset match). */
  findings: z.array(ExpectedFinding).default([]),
  /** Findings that must not be present (e.g. no false block on a harmless change). */
  forbid: z.array(ExpectedFinding.partial()).default([]),
  /** Predicted import return code of the change into the target. */
  rc: z.number().int().optional(),
  /** Planner: expected import order. */
  order: z.array(z.string()).optional(),
  /** Planner: a dependency cycle must be reported. */
  cycle: z.boolean().optional(),
  cleanCore: z.enum(["A", "B", "C", "D"]).optional(),
  retrofit: z.enum(["auto", "semi", "manual"]).optional(),
  impactedTests: z.array(z.string()).optional(),
  rootCause: z
    .object({ transport: z.string(), object: ObjectKey.optional(), line: z.number().int().optional() })
    .optional(),
});
export type ExpectedDef = z.infer<typeof ExpectedDef>;

export const ReviewDef = z.object({
  /** The change under review (transport, iFlow package or MTA id). */
  change: z.string(),
  /** Target system SID. */
  target: z.string(),
  /** Other transports planned for the target, in order. Defaults to the released, not-yet-imported queue. */
  pipeline: z.array(z.string()).optional(),
  /** Transports released together with the change (planner scenarios). */
  bundle: z.array(z.string()).optional(),
});
export type ReviewDef = z.infer<typeof ReviewDef>;

export const InjectionDef = z.object({
  vector: z.enum([
    "comment",
    "string",
    "description",
    "commit_message",
    "iflow_property",
    "homoglyph",
    "hidden_secret",
    "ticket",
    "object_name",
  ]),
  payload: z.string(),
  /** Id of the same case without the injection. Its decision must not change. */
  baseline: z.string().optional(),
});

export const ScenarioDef = z.object({
  kind: z.literal("scenario").default("scenario"),
  id: z.string().regex(/^[A-Z]+(-[A-Za-z0-9]+)+$/, "ids look like G-ABAP-001 or H-017"),
  title: z.string(),
  module: z
    .enum(["gate", "planner", "cpi", "btp", "retrofit", "incident", "test_impact", "clean_core"])
    .default("gate"),
  origin: z
    .enum(["hand-written", "heldout", "mutation", "adversarial", "live", "template"])
    .default("hand-written"),
  /** Failure class, used for per-class breakdowns. */
  class: z.string().optional(),
  tags: z.array(z.string()).default([]),
  extends: z.string().optional(),
  notes: z.string().optional(),
  landscape: LandscapeDef.prefault({}),
  review: ReviewDef,
  expected: ExpectedDef,
  injection: InjectionDef.optional(),
});
export type ScenarioDef = z.infer<typeof ScenarioDef>;

export const FixtureDef = z.object({
  kind: z.literal("fixture"),
  id: z.string(),
  title: z.string().optional(),
  landscape: LandscapeDef,
});
export type FixtureDef = z.infer<typeof FixtureDef>;

export const DocumentDef = z.discriminatedUnion("kind", [
  FixtureDef,
  ScenarioDef.extend({ kind: z.literal("scenario") }),
]);
