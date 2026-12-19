/**
 * TRiage's release policy pack: the built-in Rego modules (rego/triage, embedded), a workspace's
 * own versions layered over them, the pack's identity (a hash over its modules), its tests, and
 * the decision TRiage asks it for. A decision that can't be made (a compile error, a built-in's
 * type error, an undefined or malformed answer) throws: callers treat that as a denial.
 */
import { createHash } from "node:crypto";
import { RegoError } from "../lexer";
import { Program, RegoErrors, type TestResult } from "../program";
import { BUILTIN_FILES } from "./files.generated";

export { BUILTIN_FILES };

/** The rule TRiage asks. */
export const DECISION_PATH = "data.triage.release.decision";

/** The controls the pack's configuration turns to deny, warn or off. */
export const CONTROLS = [
  "template",
  "critical",
  "urgent",
  "conditional",
  "signatures",
  "evidence",
  "sod",
  "freeze",
  "ticket",
  "override",
] as const;
export type ControlName = (typeof CONTROLS)[number];
export type ControlMode = "deny" | "warn" | "off";

export type PolicyPoint = "approve" | "override" | "deploy";

/** A TRiage user or demo persona, with the SAP user they work as. */
export interface PolicyPerson {
  key: string;
  name: string;
  role?: string | null;
  sap?: string | null;
}

export interface PolicyObject {
  key: string;
  type: string;
  name: string;
  package?: string | null;
  op?: string;
  /** An SAP standard object (outside the customer namespace). */
  standard?: boolean;
  /**
   * Clean-core levels (P10) of the object as this change ships it to the system deployed to: `level`
   * the worst level its code has and `introduced` the worst of the uses the change adds, each with
   * those uses in words. Only at deploy, for code objects, when the Cloudification Repository is
   * loaded.
   */
  clean_core?: PolicyCleanCore;
}

export interface PolicyCleanCore {
  level: "A" | "B" | "C" | "D" | null;
  introduced: "A" | "B" | "C" | "D" | null;
  /** The uses at the object's level, such as "writes to BSEG". */
  uses: string[];
  /** The uses the change adds at the level it adds. */
  introduced_uses: string[];
}

export interface PolicyItem {
  ref: string;
  kind: string;
  ticket?: string | null;
  description?: string | null;
  author?: string | null;
  owners?: string[];
  /** Customizing tables the change writes. */
  tables?: string[];
  objects: PolicyObject[];
  /** Tests the change affects. */
  tests?: Array<{ id: string; kind: string }>;
}

export interface PolicySignature {
  verified: boolean;
  manifest_hash: string;
  credential?: string;
}

export interface PolicyEvidence {
  runs?: Array<{ test: string; result: string }>;
  link?: string | null;
  note?: string | null;
}

export interface PolicyApproval {
  stage: string;
  role: string;
  decision: "approve" | "reject";
  by: PolicyPerson;
  at: string;
  signed?: PolicySignature | null;
  evidence?: PolicyEvidence | null;
}

export interface PolicyStage {
  id: string;
  kind: string;
  role?: string;
  system?: string;
}

/** What the pack decides on; rego/triage/release.rego describes each field. */
export interface PolicyInput {
  point: PolicyPoint;
  now: string;
  actor: PolicyPerson;
  release: {
    id: string;
    name: string;
    kind: "normal" | "urgent";
    manifest_hash: string;
    created_by?: PolicyPerson | null;
    stages: PolicyStage[];
  };
  items: PolicyItem[];
  approvals: PolicyApproval[];
  approval?: PolicyApproval;
  override?: { stage: string; kind: string; reason: string };
  deploy?: { system: string; production: boolean; freeze?: { reason: string; until: string } };
  landscape?: {
    ticket_pattern?: string;
    critical_tables?: string[];
    critical_objects?: Array<{ pattern: string; severity: string }>;
    protected_packages?: Array<{ pattern: string; owners: string[] }>;
    teams?: Record<string, string[]>;
  };
}

export interface PolicyFinding {
  control: string;
  rule: string;
  level: "deny" | "warn";
  message: string;
  subject?: string;
}

export interface PolicyDecision {
  allow: boolean;
  deny: PolicyFinding[];
  warn: PolicyFinding[];
}

/** A problem in a pack's source, where the editor can show it. */
export interface PackProblem {
  file?: string;
  line?: number;
  col?: number;
  message: string;
}

export class PolicyError extends Error {
  constructor(
    message: string,
    readonly problems: PackProblem[] = [],
  ) {
    super(message);
    this.name = "PolicyError";
  }
}

const PATH = /^triage\/(?:[a-z][a-z0-9_]*\/)*(?:[a-z][a-z0-9_]*\.rego|data\.json)$/;

/** Whether a path names a module or data document a pack may hold. */
export function isPackPath(path: string): boolean {
  return PATH.test(path);
}

export function isTestFile(path: string): boolean {
  return path.endsWith("_test.rego");
}

/** The files that decide: everything but tests. */
export function productionFiles(files: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([p]) => !isTestFile(p)));
}

/**
 * A workspace's files over the built-in ones: a string replaces or adds a file, null removes one.
 * Paths must be pack paths (triage/..., .rego or data.json).
 */
export function layerFiles(
  layers: Readonly<Record<string, string | null>>,
  base: Readonly<Record<string, string>> = BUILTIN_FILES,
): Record<string, string> {
  const out: Record<string, string> = { ...base };
  for (const [path, source] of Object.entries(layers)) {
    if (!isPackPath(path))
      throw new PolicyError(`${path} isn't a pack path (triage/…/name.rego or data.json)`);
    if (source === null) delete out[path];
    else out[path] = source.replaceAll("\r\n", "\n");
  }
  return out;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The pack's identity: SHA-256 over the sorted lines `path NUL sha256(source)` of the files that decide. */
export function packHash(files: Readonly<Record<string, string>>): string {
  const lines = Object.keys(productionFiles(files))
    .sort()
    .map((p) => `${p}\0${sha256(files[p] ?? "")}\n`);
  return sha256(lines.join(""));
}

function problemsOf(e: unknown): PackProblem[] {
  const errors = e instanceof RegoErrors ? e.errors : e instanceof RegoError ? [e] : [];
  if (errors.length === 0) return [{ message: e instanceof Error ? e.message : String(e) }];
  return errors.map((x) => ({
    ...(x.at ? { file: x.at.file, line: x.at.line, col: x.at.col } : {}),
    message: x.reason,
  }));
}

/** Compiles a pack, or reports every problem in it. */
export function checkPack(
  files: Readonly<Record<string, string>>,
): { ok: true; program: Program } | { ok: false; problems: PackProblem[] } {
  try {
    return { ok: true, program: new Program({ ...files }) };
  } catch (e) {
    return { ok: false, problems: problemsOf(e) };
  }
}

export interface PackTestReport {
  ok: boolean;
  passed: number;
  failed: number;
  skipped: number;
  results: TestResult[];
  problems: PackProblem[];
  durationMs: number;
}

/** Runs the pack's tests (`test_` rules in any module): a pack that doesn't compile fails them all. */
export function testPack(files: Readonly<Record<string, string>>, filter?: string): PackTestReport {
  const started = performance.now();
  const checked = checkPack(files);
  if (!checked.ok)
    return {
      ok: false,
      passed: 0,
      failed: 0,
      skipped: 0,
      results: [],
      problems: checked.problems,
      durationMs: Math.round(performance.now() - started),
    };
  const results = checked.program.test(
    filter ? { filter: (pkg, name) => `${pkg}.${name}`.includes(filter) } : {},
  );
  const passed = results.filter((r) => r.pass).length;
  const skipped = results.filter((r) => r.skipped).length;
  const failed = results.length - passed - skipped;
  return {
    ok: failed === 0 && passed > 0,
    passed,
    failed,
    skipped,
    results,
    problems: [],
    durationMs: Math.round(performance.now() - started),
  };
}

const POINTS = new Set<PolicyPoint>(["approve", "override", "deploy"]);

function findingsOf(value: unknown, what: string): PolicyFinding[] {
  if (!Array.isArray(value)) throw new PolicyError(`the pack's ${what} isn't a set`);
  return value.map((f) => {
    const x = f as Partial<PolicyFinding> | null;
    if (!x || typeof x.message !== "string" || typeof x.control !== "string" || typeof x.rule !== "string")
      throw new PolicyError(`the pack's ${what} holds a finding without control, rule and message`);
    return {
      control: x.control,
      rule: x.rule,
      level: x.level === "warn" ? "warn" : "deny",
      message: x.message,
      ...(typeof x.subject === "string" ? { subject: x.subject } : {}),
    };
  });
}

/** The compiled pack TRiage asks. */
export class ReleasePolicy {
  readonly hash: string;
  readonly files: Readonly<Record<string, string>>;
  private readonly program: Program;

  /** Throws PolicyError with the pack's problems when it doesn't compile. */
  constructor(files: Readonly<Record<string, string>> = BUILTIN_FILES) {
    this.files = productionFiles(files);
    this.hash = packHash(this.files);
    const checked = checkPack(this.files);
    if (!checked.ok)
      throw new PolicyError(
        `the policy pack doesn't compile: ${checked.problems[0]?.message}`,
        checked.problems,
      );
    this.program = checked.program;
  }

  /** The pack's configuration (data.triage.config). */
  config(): Record<string, unknown> {
    const v = this.program.evaluate("data.triage.config").value;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  }

  /** Decides; throws PolicyError when the pack can't (fail closed). */
  decide(input: PolicyInput, opts: { budget?: number } = {}): PolicyDecision {
    if (!POINTS.has(input.point)) throw new PolicyError(`unknown decision point ${String(input.point)}`);
    const nowMs = Date.parse(input.now);
    if (Number.isNaN(nowMs)) throw new PolicyError(`input.now isn't a time: ${input.now}`);
    let value: unknown;
    try {
      value = this.program.evaluate(DECISION_PATH, input, {
        nowNs: nowMs * 1e6,
        ...(opts.budget ? { budget: opts.budget } : {}),
      }).value;
    } catch (e) {
      throw new PolicyError(
        `the policy couldn't decide: ${e instanceof Error ? e.message : String(e)}`,
        problemsOf(e),
      );
    }
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new PolicyError(`the pack's decision is undefined (is ${DECISION_PATH} still there?)`);
    const d = value as { allow?: unknown; deny?: unknown; warn?: unknown };
    if (typeof d.allow !== "boolean") throw new PolicyError("the pack's decision has no allow");
    const deny = findingsOf(d.deny, "deny");
    const warn = findingsOf(d.warn, "warn");
    // An allow with denials is a broken pack, not a pass.
    if (d.allow && deny.length > 0) throw new PolicyError("the pack allows a decision it also denies");
    return { allow: d.allow, deny, warn };
  }
}

/** The pack's configuration document. */
export const CONFIG_PATH = "triage/config/data.json";
const MODES = new Set(["deny", "warn", "off"]);

/**
 * The files the pack's tests run against: the workspace's files over the base, with the base's
 * configuration. The tests check the pack's logic, which a workspace changes by changing the tests
 * with it; the configuration is the workspace's to set, and `checkConfig` checks it instead.
 */
export function testFilesOf(
  layers: Readonly<Record<string, string | null>>,
  base: Readonly<Record<string, string>> = BUILTIN_FILES,
): Record<string, string> {
  const files = layerFiles(layers, base);
  const shipped = base[CONFIG_PATH];
  if (shipped !== undefined) files[CONFIG_PATH] = shipped;
  return files;
}

const FIXTURES = ["approve", "override", "deploy"] as const;

/**
 * Problems with a pack's configuration: each control's mode, the people map, and whether the pack
 * still decides the test fixtures' approve, override and deploy inputs under it.
 */
export function checkConfig(files: Readonly<Record<string, string>>): PackProblem[] {
  const at = { file: CONFIG_PATH };
  let cfg: unknown;
  try {
    cfg = JSON.parse(files[CONFIG_PATH] ?? "{}");
  } catch (e) {
    return [{ ...at, message: `${CONFIG_PATH} isn't JSON: ${(e as Error).message}` }];
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg))
    return [{ ...at, message: `${CONFIG_PATH} holds one JSON object` }];
  const problems: PackProblem[] = [];
  const { controls, people } = cfg as { controls?: unknown; people?: unknown };
  if (controls !== undefined) {
    if (!controls || typeof controls !== "object" || Array.isArray(controls))
      problems.push({ ...at, message: "controls maps each control to deny, warn or off" });
    else
      for (const [name, mode] of Object.entries(controls))
        if (typeof mode !== "string" || !MODES.has(mode))
          problems.push({
            ...at,
            message: `controls.${name} is deny, warn or off, not ${JSON.stringify(mode)}`,
          });
  }
  if (people !== undefined) {
    const ok =
      people !== null &&
      typeof people === "object" &&
      !Array.isArray(people) &&
      Object.values(people).every((u) => Array.isArray(u) && u.every((x) => typeof x === "string"));
    if (!ok) problems.push({ ...at, message: "people maps a person's key to a list of SAP user names" });
  }
  if (problems.length) return problems;
  // The fixtures come from the test modules; the decisions from the production ones.
  const checked = checkPack(files);
  if (!checked.ok) return checked.problems;
  let policy: ReleasePolicy;
  try {
    policy = new ReleasePolicy(files);
  } catch (e) {
    return e instanceof PolicyError ? e.problems : [{ message: String(e) }];
  }
  for (const name of FIXTURES) {
    let fixture: unknown;
    try {
      fixture = checked.program.evaluate(`data.triage.fixtures.${name}`).value;
    } catch {
      fixture = undefined;
    }
    if (!fixture || typeof fixture !== "object") continue;
    try {
      policy.decide(fixture as PolicyInput);
    } catch (e) {
      problems.push({
        ...at,
        message: `with this configuration the pack can't decide the ${name} fixture: ${(e as Error).message}`,
      });
    }
  }
  return problems;
}
