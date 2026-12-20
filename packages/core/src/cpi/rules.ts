/**
 * The 10 CPI rules (plan P11, M6), run on one iFlow for the environment it is headed to. Values are
 * resolved the way the tenant would resolve them: `{{parameter}}` placeholders through the parameter
 * manager's values for that environment, else the archive's own. Findings use the gate's shape (check
 * `cpi_rules`), name the iFlow as their object, and point at an adapter, step, script line or
 * parameter in `ref`. Credentials found are never echoed: the excerpt shows where, not what.
 *
 *  1 non_production_endpoint        a receiver calls a non-production host, in a package headed for PRD
 *  2 payload_logging                tracing on, or a script attaches the payload to the message log
 *  3 hardcoded_credential           a password, key or token written into properties, parameters or scripts
 *  4 missing_exception_subprocess   an integration process without an exception subprocess
 *  5 csrf_disabled                  an HTTPS sender with CSRF protection off
 *  6 unbounded_retry, no_timeout    JMS retries without a dead-letter queue, loops without a limit, timeouts of 0
 *  7 deprecated_adapter             an adapter older than the oldest version the tenant still supports
 *  8 groovy_dynamic_eval, groovy_unbounded_loop, groovy_personal_data_log   risky Groovy
 *  9 parameter_missing, parameter_invalid   an externalized parameter without a usable value for the target
 * 10 mapping_without_regression     a mapping changed with no regression case covering it
 */
import { credentialShape } from "../abap/secrets";
import { compareVersions } from "../btp/mta";
import type { Finding, Severity } from "../model/types";
import {
  type IflowAdapter,
  type IflowModel,
  type IflowScript,
  type IflowStep,
  iflowKey,
  parameterRefsIn,
} from "./model";
import {
  type CpiEnvironment,
  isPlaceholder,
  parameterKind,
  resolveValue,
  validateParameters,
} from "./params";
import {
  argumentsAt,
  conditionsAt,
  lineAt,
  maskScript,
  messageLogVariables,
  namesRead,
  tokens,
  variablesFromNames,
} from "./script";

export interface CpiRuleDef {
  n: number;
  /** Rule ids this rule reports findings under. */
  ids: string[];
  title: string;
}

export const CPI_RULES: readonly CpiRuleDef[] = [
  { n: 1, ids: ["non_production_endpoint"], title: "Non-production endpoint in a package headed for PRD" },
  { n: 2, ids: ["payload_logging"], title: "Payload logging or tracing switched on" },
  { n: 3, ids: ["hardcoded_credential"], title: "Hard-coded credentials in properties or scripts" },
  { n: 4, ids: ["missing_exception_subprocess"], title: "Missing exception subprocess" },
  { n: 5, ids: ["csrf_disabled"], title: "CSRF protection off on an HTTP sender" },
  { n: 6, ids: ["unbounded_retry", "no_timeout"], title: "Unbounded retries, or no timeouts" },
  { n: 7, ids: ["deprecated_adapter"], title: "Deprecated adapter version" },
  {
    n: 8,
    ids: ["groovy_dynamic_eval", "groovy_unbounded_loop", "groovy_personal_data_log"],
    title: "Risky Groovy: dynamic evaluation, unbounded loops, logging personal data",
  },
  {
    n: 9,
    ids: ["parameter_missing", "parameter_invalid"],
    title: "Externalized parameter missing for the target",
  },
  { n: 10, ids: ["mapping_without_regression"], title: "Mapping changed without a regression case" },
];

/** A regression case: test messages that run through an iFlow's mappings and check the output. */
export interface RegressionCase {
  name: string;
  /** Mapping paths it exercises, as they appear in the archive. */
  mappings: string[];
}

export interface CpiRuleContext {
  /** The environment the package is headed for. */
  target: CpiEnvironment;
  /** Every environment of the landscape, so hosts used by test environments count as non-production. */
  environments?: readonly CpiEnvironment[] | undefined;
  /** The version running in the target now, for rule 10. */
  deployed?: IflowModel | undefined;
  regressionCases?: readonly RegressionCase[] | undefined;
}

const TRUE = /^(true|1|yes|on|x)$/i;
const FALSE = /^(false|0|no|off|)$/;

/** Host labels that name a non-production system. */
const NONPROD_LABEL =
  /(^|[.-])(dev|devel|development|qa|qas|qual|test|tst|testing|uat|sandbox|sbx|stage|staging|stg|preprod|demo|mock|trial)\d*([.-]|$)/i;
/** Names reserved for tests and examples (RFC 2606, RFC 6761). */
const RESERVED = /(^|\.)(example\.(com|net|org)|[^.]+\.(test|example|invalid|localhost))$/i;

export function hostOf(value: string): string | undefined {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/?#\s]+)/i.exec(value.trim());
  if (m) return (m[1] as string).toLowerCase();
  if (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d+)?$/i.test(value.trim()))
    return value.trim().toLowerCase().replace(/:\d+$/, "");
  return undefined;
}

/** Whether a host belongs to a non-production system: listed for the landscape, or named so. */
export function isNonProductionHost(host: string, listed: readonly string[] = []): boolean {
  const h = host.toLowerCase();
  for (const l of listed) {
    const x = l.toLowerCase();
    if (x.startsWith(".") ? h === x.slice(1) || h.endsWith(x) : h === x) return true;
  }
  if (h === "localhost" || h === "127.0.0.1" || h === "[::1]" || RESERVED.test(h)) return true;
  // The top-level domain says nothing about the system: `.dev` is a public domain like any other.
  const labels = h.split(".");
  return NONPROD_LABEL.test(labels.length > 1 ? labels.slice(0, -1).join(".") : h);
}

const ENDPOINT_PROPERTY =
  /^(address|Address|url|URL|host|Host|endpoint|server|Server|hostname|serviceUrl|httpAddressWithoutQuery)$/;
const TIMEOUT_PROPERTY =
  /^(httpRequestTimeout|requestTimeout|receiveTimeOut|receiveTimeout|socketTimeout|timeout|Timeout|connectTimeout|connectionTimeout)$/;
const SECRET_KEY =
  /^(password|passwd|pwd|secret|clientSecret|client_secret|apiKey|api_key|apikey|x-api-key|token|accessToken|access_token|privateKey|private_key|authorization|Authorization)$/i;
const PERSONAL = new Set([
  "email",
  "phone",
  "mobile",
  "birth",
  "birthday",
  "birthdate",
  "dob",
  "ssn",
  "iban",
  "passport",
  "salary",
  "firstname",
  "lastname",
  "fullname",
  "surname",
  "givenname",
  "familyname",
  "gender",
  "nationality",
]);
const PERSONAL_PAIRS = new Set([
  "first name",
  "last name",
  "full name",
  "given name",
  "family name",
  "birth date",
  "date birth",
  "social security",
  "national id",
  "tax id",
  "home address",
  "street address",
]);

/** A Content Modifier's exchange property and header table rows. */
export function tableRows(value: string): Array<Record<string, string>> {
  const rows: Array<Record<string, string>> = [];
  for (const row of value.matchAll(/<row>([\s\S]*?)<\/row>/g)) {
    const cells: Record<string, string> = {};
    for (const c of (row[1] as string).matchAll(/<cell(?:\s+id=['"]([^'"]*)['"])?\s*>([\s\S]*?)<\/cell>/g))
      if (c[1])
        cells[c[1]] = (c[2] as string).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    rows.push(cells);
  }
  return rows;
}

/** Splits a call's argument text at its top-level commas. */
export function splitArguments(text: string): string[] {
  const masked = maskScript(text);
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let k = 0; k < masked.length; k++) {
    const c = masked[k];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(start, k).trim());
      start = k + 1;
    }
  }
  out.push(text.slice(start).trim());
  return out.filter((a) => a !== "");
}

const BODY = /getBody\s*\(|\.body\b|\bgetBodyAsString\b/;

/** Variables that hold the message body: `def body = message.getBody(String)`, and copies of it. */
export function bodyVariables(src: string): Set<string> {
  const out = new Set<string>();
  const assign = /\b(?:def|String|Object|var|final)?\s*([A-Za-z_]\w*)\s*=\s*([^;\n]+)/g;
  for (let pass = 0; pass < 2; pass++)
    for (const m of src.matchAll(assign)) {
      const rhs = m[2] as string;
      if (BODY.test(rhs) || [...out].some((v) => new RegExp(`\\b${v}\\b`).test(rhs))) out.add(m[1] as string);
    }
  return out;
}

/** Verbs that make a name a switch or an action (`send_email`, `notifyPhone`), not the data itself. */
const ACTION = new Set([
  "send",
  "notify",
  "enable",
  "enabled",
  "use",
  "is",
  "has",
  "allow",
  "validate",
  "check",
  "format",
]);

/** The personal-data word a logged value refers to, if any. String literals in it are labels, not data. */
export function personalData(value: string): string | undefined {
  const code = maskScript(value);
  for (const ident of code.match(/[A-Za-z_][\w.]*/g) ?? []) {
    const t = tokens(ident);
    if (t.some((w) => ACTION.has(w))) continue;
    const pairs = t.slice(1).map((w, k) => `${t[k]} ${w}`);
    const hit = t.find((w) => PERSONAL.has(w)) ?? pairs.find((p) => PERSONAL_PAIRS.has(p));
    if (hit) return hit;
  }
  return undefined;
}

interface Located {
  severity: Severity;
  rule: string;
  ref: string;
  message: string;
  line?: number | undefined;
  excerpt?: string | undefined;
  key: string;
}

export class CpiRules {
  private readonly out: Located[] = [];
  private readonly prd: boolean;
  private readonly listedHosts: string[];

  constructor(
    readonly iflow: IflowModel,
    readonly ctx: CpiRuleContext,
  ) {
    this.prd = ctx.target.role === "PRD";
    // Hosts that test environments use for this iFlow are non-production by definition.
    const hosts = new Set(ctx.target.nonProductionHosts ?? []);
    for (const env of ctx.environments ?? [])
      if (env.role !== "PRD")
        for (const name of iflow.parameterRefs) {
          const v = env.parameters[name];
          const h = v ? hostOf(v) : undefined;
          const kind = parameterKind(iflow, name);
          if (h && (kind === "endpoint" || kind === "host")) hosts.add(h);
        }
    this.listedHosts = [...hosts];
  }

  private add(f: Located): void {
    if (!this.out.some((x) => x.key === f.key)) this.out.push(f);
  }

  private resolve(value: string) {
    return resolveValue(value, this.iflow, this.ctx.target);
  }

  private where(value: string): string {
    const refs = parameterRefsIn(value);
    return refs.length > 0 ? ` (from {{${refs.join("}}, {{")}}} for ${this.ctx.target.name})` : "";
  }

  /** Scripts a Script step runs, with the step; scripts in the archive no step names run nowhere. */
  private scriptsRun(): Array<{ script: IflowScript; step?: IflowStep | undefined }> {
    const byFile = new Map<string, IflowStep>();
    for (const s of this.iflow.steps)
      if (s.activityType === "Script" && s.properties.script) byFile.set(s.properties.script, s);
    return this.iflow.scripts.map((script) => ({
      script,
      step: byFile.get(script.path.slice(script.path.lastIndexOf("/") + 1)),
    }));
  }

  /** Rule 1. */
  nonProductionEndpoint(): void {
    if (!this.prd) return;
    for (const a of this.iflow.adapters) {
      if (a.direction !== "receiver") continue;
      const seen = new Set<string>();
      for (const [k, raw] of Object.entries(a.properties)) {
        if (!ENDPOINT_PROPERTY.test(k) || raw === "") continue;
        const value = this.resolve(raw).value;
        const host = hostOf(value);
        if (!host || seen.has(host) || !isNonProductionHost(host, this.listedHosts)) continue;
        seen.add(host);
        this.add({
          severity: "BLOCK",
          rule: "non_production_endpoint",
          ref: `adapter:${a.id}`,
          message: `${a.type} receiver ${a.participant || a.name} calls ${host}, a non-production host, in a package headed for ${this.ctx.target.name}${this.where(raw)}`,
          excerpt: `${k} = ${value}`,
          key: `npe|${a.id}|${host}`,
        });
      }
    }
  }

  /** Exchange properties a Content Modifier sets, with the value they get in the target ("\u0000": unknown). */
  private propertyValues(): Map<string, { value: string; raw: string }> {
    const out = new Map<string, { value: string; raw: string }>();
    for (const s of this.iflow.steps) {
      for (const table of ["propertyTable", "headerTable"]) {
        const t = s.properties[table];
        if (!t) continue;
        for (const row of tableRows(t)) {
          const name = row.Name;
          if (!name || (row.Type && row.Type !== "constant")) continue;
          const v = row.Value ?? "";
          const r = this.resolve(v);
          out.set(name, { value: r.missing.length > 0 ? "\u0000" : r.value, raw: v });
        }
      }
    }
    return out;
  }

  /** Rule 2. */
  payloadLogging(): void {
    const sev: Severity = this.prd ? "BLOCK" : "WARN";
    const trace = this.iflow.properties.ServerTrace;
    if (trace && TRUE.test(this.resolve(trace).value))
      this.add({
        severity: sev,
        rule: "payload_logging",
        ref: "iflow",
        message: `Server trace is switched on${this.where(trace)}: every message's payload is kept in the trace`,
        excerpt: `ServerTrace = ${this.resolve(trace).value}`,
        key: "trace",
      });
    const level = this.iflow.properties.log;
    if (level && /trace|debug/i.test(this.resolve(level).value))
      this.add({
        severity: sev,
        rule: "payload_logging",
        ref: "iflow",
        message: `The log level is ${this.resolve(level).value}${this.where(level)}: payloads are written to the message processing log`,
        key: "loglevel",
      });
    const props = this.propertyValues();
    for (const { script, step } of this.scriptsRun()) {
      if (!step) continue;
      const masked = maskScript(script.source);
      const logs = messageLogVariables(script.source);
      const vars = variablesFromNames(script.source);
      const bodies = bodyVariables(script.source);
      const call =
        /\b([A-Za-z_]\w*)\s*\??\.\s*addAttachmentAsString\s*\(|getMessageLog\s*\([^)]*\)\s*\??\.\s*addAttachmentAsString\s*\(/g;
      for (const m of masked.matchAll(call)) {
        if (m[1] && !logs.has(m[1])) continue;
        const at = m.index as number;
        // Only the payload counts: the attachment's content must come from the message body.
        const content = splitArguments(argumentsAt(script.source, masked, at + m[0].length - 1))[1] ?? "";
        if (!BODY.test(content) && ![...bodies].some((v) => new RegExp(`\\b${v}\\b`).test(content))) continue;
        const { state, on } = this.switchState(conditionsAt(script.source, masked, at), logs, vars, props);
        if (state !== "on") continue;
        const line = lineAt(script.source, at);
        const target = this.ctx.target.name;
        const switches = on.map((name) => {
          const p = props.get(name);
          const refs = p ? parameterRefsIn(p.raw) : [];
          return refs.length > 0
            ? `${name} is ${p?.value} for ${target} (from {{${refs[0]}}}: set it off in the parameter manager)`
            : `${name} is ${p?.value}`;
        });
        this.add({
          severity: sev,
          rule: "payload_logging",
          ref: `script:${script.path}`,
          line,
          message: `${script.path} attaches the payload to the message processing log in step ${step.name || step.id}, and ${
            switches.length > 0 ? switches.join(", ") : `nothing switches it off for ${target}`
          }`,
          excerpt: (script.source.split("\n")[line - 1] ?? "").trim(),
          key: `attach|${script.path}|${line}`,
        });
      }
    }
  }

  /**
   * Whether a statement under these conditions runs in the target: "on" when nothing but a null check
   * on the log guards it, or every switch it reads resolves to on; "off" when a switch is off; "unknown"
   * when a condition reads something the rules can't resolve. `on` names the switches that are on.
   */
  private switchState(
    conditions: string[],
    logs: Set<string>,
    vars: Map<string, string>,
    props: Map<string, { value: string; raw: string }>,
  ): { state: "on" | "off" | "unknown"; on: string[] } {
    let state: "on" | "off" | "unknown" = "on";
    const onNames: string[] = [];
    const unknown = { state: "unknown" as const, on: [] };
    for (const cond of conditions) {
      const header = /\(([\s\S]*)\)/.exec(cond)?.[1] ?? cond;
      // A null check on the message log is not a switch.
      const stripped = header
        .split(/&&/)
        .filter(
          (part) =>
            ![...logs].some((l) =>
              new RegExp(`^\\s*!?\\s*\\(?\\s*${l}\\s*(!=|==)\\s*null\\s*\\)?\\s*$|^\\s*${l}\\s*$`).test(part),
            ),
        )
        .join("&&");
      if (stripped.trim() === "") continue;
      const names = new Set(namesRead(stripped));
      for (const [v, name] of vars) if (new RegExp(`\\b${v}\\b`).test(stripped)) names.add(name);
      if (names.size === 0) return unknown;
      for (const name of names) {
        const value = props.get(name)?.value;
        if (value === undefined || value === "\u0000") return unknown;
        const negated =
          /==\s*["']false["']|!=\s*["']true["']|equalsIgnoreCase\s*\(\s*["']false["']\s*\)|!\s*[A-Za-z_]/.test(
            stripped,
          );
        const on = TRUE.test(value.trim())
          ? !negated
          : FALSE.test(value.trim().toLowerCase())
            ? negated
            : undefined;
        if (on === undefined) return unknown;
        if (!on) state = "off";
        else onNames.push(name);
      }
    }
    return { state, on: state === "on" ? onNames : [] };
  }

  /** Rule 3. */
  hardcodedCredentials(): void {
    const visit = (props: Record<string, string>, ref: string, what: string) => {
      for (const [k, v] of Object.entries(props)) {
        if (v === "") continue;
        // Content Modifier rows: a constant Authorization header or API key.
        if (k === "headerTable" || k === "propertyTable")
          for (const row of tableRows(v)) {
            const val = row.Value ?? "";
            if (row.Type && row.Type !== "constant") continue;
            if (val === "" || /\{\{|\$\{/.test(val) || isPlaceholder(val)) continue;
            if (SECRET_KEY.test(row.Name ?? "") || credentialShape(val))
              this.add({
                severity: "BLOCK",
                rule: "hardcoded_credential",
                ref,
                message: `${what} sets ${row.Name} to a constant credential: keep it in the tenant's security material`,
                excerpt: `${row.Name} = ****`,
                key: `cred|${ref}|row|${row.Name}`,
              });
          }
        if (/\{\{|\$\{/.test(v) || isPlaceholder(v)) continue;
        if (/alias|credentialName|keystore|authenticationMethod|authentication$/i.test(k)) continue;
        const shape = credentialShape(v);
        const named = SECRET_KEY.test(k) && v.trim().length >= 4;
        if (shape || named)
          this.add({
            severity: "BLOCK",
            rule: "hardcoded_credential",
            ref,
            message: `${what} has a ${shape ? shape.replace(/_/g, " ") : "credential"} written into property ${k}: keep it in the tenant's security material and reference its alias`,
            excerpt: `${k} = ****`,
            key: `cred|${ref}|${k}`,
          });
      }
    };
    for (const a of this.iflow.adapters)
      visit(a.properties, `adapter:${a.id}`, `${a.type} ${a.direction} ${a.participant || a.name}`);
    for (const s of this.iflow.steps) visit(s.properties, `step:${s.id}`, `Step ${s.name || s.id}`);
    // Parameters the archive ships for password-like properties.
    for (const name of this.iflow.parameterRefs) {
      const shipped = this.iflow.parameters[name];
      if (!shipped || isPlaceholder(shipped) || shipped.trim().length < 4) continue;
      const usedAsSecret = [
        ...this.iflow.adapters.map((a) => a.properties),
        ...this.iflow.steps.map((s) => s.properties),
      ].some((p) =>
        Object.entries(p).some(([k, v]) => SECRET_KEY.test(k) && parameterRefsIn(v).includes(name)),
      );
      if (usedAsSecret || credentialShape(shipped))
        this.add({
          severity: "BLOCK",
          rule: "hardcoded_credential",
          ref: `param:${name}`,
          message: `The archive ships a value for {{${name}}}, which holds a credential: anyone with the package has it`,
          excerpt: `${name} = ****`,
          key: `cred|param|${name}`,
        });
    }
    for (const { script } of this.scriptsRun()) this.scriptCredentials(script);
  }

  private scriptCredentials(script: IflowScript): void {
    const src = script.source;
    const literal = /("""|'''|"|')((?:\\.|(?!\1)[^\\\n])*)\1/g;
    for (const m of src.matchAll(literal)) {
      const value = m[2] as string;
      if (value.length < 4 || isPlaceholder(value) || /\$\{|\{\{/.test(value)) continue;
      const before = src.slice(Math.max(0, (m.index as number) - 60), m.index as number);
      const end = (m.index as number) + m[0].length;
      const after = src.slice(end, end + 20);
      // A secret is long and mixed; `"init"`, `"Fetch"` or a lone `"Bearer "` prefix are not.
      const secretLike = value.length >= 8 && !/\s/.test(value) && /[^A-Za-z]/.test(value);
      const named =
        secretLike &&
        (/\b(password|passwd|pwd|secret|clientSecret|client_secret|apiKey|api_key|apikey|token|accessToken)\s*[:=]\s*$/i.test(
          before,
        ) ||
          (/set(Header|Property)\s*\(\s*["'](Authorization|x-api-key|apikey|APIKey|password)["']\s*,\s*$/i.test(
            before,
          ) &&
            /^\s*\)/.test(after)));
      const shape = credentialShape(value);
      if (!named && !shape) continue;
      const line = lineAt(src, m.index as number);
      this.add({
        severity: "BLOCK",
        rule: "hardcoded_credential",
        ref: `script:${script.path}`,
        line,
        message: `${script.path} line ${line} has a ${shape ? shape.replace(/_/g, " ") : "credential"} in a string literal: read it from the tenant's security material instead`,
        excerpt: `${(src.split("\n")[line - 1] ?? "").trim().replace(value, "****")}`,
        key: `cred|${script.path}|${line}`,
      });
    }
  }

  /** Rule 4. */
  exceptionSubprocess(): void {
    const processes = this.iflow.processes;
    if (!processes) return;
    for (const p of processes) {
      if (!p.main) continue;
      const has = this.iflow.steps.some(
        (s) => s.process === p.name && s.activityType === "ErrorEventSubProcessTemplate",
      );
      if (!has)
        this.add({
          severity: "WARN",
          rule: "missing_exception_subprocess",
          ref: `process:${p.id}`,
          message: `Integration process ${p.name} has no exception subprocess: a failing message ends without handling, alerting or a clean response`,
          key: `exc|${p.id}`,
        });
    }
  }

  /** Rule 5. */
  csrf(): void {
    for (const a of this.iflow.adapters) {
      if (a.direction !== "sender" || a.type !== "HTTPS") continue;
      const raw = a.properties.xsrfProtection;
      if (raw === undefined) continue;
      const v = this.resolve(raw).value.trim();
      if (/^(0|false)$/i.test(v))
        this.add({
          severity: "WARN",
          rule: "csrf_disabled",
          ref: `adapter:${a.id}`,
          message: `HTTPS sender ${a.participant || a.name} has CSRF protection off${this.where(raw)}: a browser with a session can be made to post to it`,
          excerpt: `xsrfProtection = ${v}`,
          key: `csrf|${a.id}`,
        });
    }
  }

  /** Rule 6. */
  retriesAndTimeouts(): void {
    for (const a of this.iflow.adapters) {
      if (a.type === "JMS" && a.direction === "sender") {
        const raw = a.properties.useDeadLetterQueue;
        if (raw !== undefined && /^(0|false)$/i.test(this.resolve(raw).value.trim()))
          this.add({
            severity: "WARN",
            rule: "unbounded_retry",
            ref: `adapter:${a.id}`,
            message: `JMS sender ${a.participant || a.name} retries without a dead-letter queue: a message that keeps failing is retried until it expires`,
            excerpt: "useDeadLetterQueue = 0",
            key: `jms|${a.id}`,
          });
      }
      if (a.direction !== "receiver") continue;
      for (const [k, raw] of Object.entries(a.properties)) {
        if (!TIMEOUT_PROPERTY.test(k) || raw === "") continue;
        const v = this.resolve(raw).value.trim();
        if (v === "0")
          this.add({
            severity: "WARN",
            rule: "no_timeout",
            ref: `adapter:${a.id}`,
            message: `${a.type} receiver ${a.participant || a.name} waits forever: ${k} is 0${this.where(raw)}`,
            excerpt: `${k} = 0`,
            key: `timeout|${a.id}|${k}`,
          });
      }
    }
    for (const s of this.iflow.steps)
      if (s.loop && s.loop.maximum === undefined)
        this.add({
          severity: "WARN",
          rule: "unbounded_retry",
          ref: `step:${s.id}`,
          message: `Looping process call ${s.name || s.id} has no maximum number of iterations: if its condition never turns false, it loops forever`,
          key: `loop|${s.id}`,
        });
  }

  /** Rule 7. */
  adapterVersions(): void {
    const min = this.ctx.target.adapterMinimum ?? {};
    for (const a of this.iflow.adapters) {
      const version = a.properties.componentVersion;
      const floor = min[`${a.type}/${a.direction}`] ?? min[a.type];
      if (!version || !floor || compareVersions(version, floor) >= 0) continue;
      this.add({
        severity: "WARN",
        rule: "deprecated_adapter",
        ref: `adapter:${a.id}`,
        message: `${a.type} ${a.direction} ${a.participant || a.name} uses adapter version ${version}; ${this.ctx.target.name} supports ${floor} and later`,
        excerpt: `componentVersion = ${version}`,
        key: `adapter|${a.id}`,
      });
    }
  }

  /** Rule 8. */
  groovy(): void {
    for (const { script } of this.scriptsRun()) {
      if (script.language !== "groovy") continue;
      const src = script.source;
      const masked = maskScript(src);
      const lineText = (at: number) => (src.split("\n")[lineAt(src, at) - 1] ?? "").trim();
      const dynamic =
        /\bEval\s*\.\s*(me|x|xy|xyz)\s*\(|(?<![.\w$])evaluate\s*\(|\bnew\s+GroovyShell\b|\bGroovyClassLoader\b|\bScriptEngineManager\b|Runtime\s*\.\s*getRuntime\s*\(\s*\)\s*\.\s*exec\s*\(|\.\s*execute\s*\(\s*\)/g;
      for (const m of masked.matchAll(dynamic)) {
        const at = m.index as number;
        this.add({
          severity: "BLOCK",
          rule: "groovy_dynamic_eval",
          ref: `script:${script.path}`,
          line: lineAt(src, at),
          message: `${script.path} line ${lineAt(src, at)} evaluates code or runs a command at run time (${m[0].replace(/\s+/g, "").replace(/\($/, "")}): message content can end up executed`,
          excerpt: lineText(at),
          key: `eval|${script.path}|${lineAt(src, at)}`,
        });
      }
      const loop = /\bwhile\s*\(\s*(true|1)\s*\)|\bfor\s*\(\s*;\s*;\s*\)/g;
      for (const m of masked.matchAll(loop)) {
        const at = m.index as number;
        const open = masked.indexOf("{", at + m[0].length);
        const between = open === -1 ? "" : masked.slice(at + m[0].length, open);
        if (open === -1 || between.trim() !== "") continue;
        let depth = 0;
        let close = -1;
        for (let k = open; k < masked.length; k++) {
          if (masked[k] === "{") depth++;
          else if (masked[k] === "}" && --depth === 0) {
            close = k;
            break;
          }
        }
        const body = masked.slice(open, close === -1 ? masked.length : close);
        if (/\b(break|return|throw)\b/.test(body)) continue;
        this.add({
          severity: "WARN",
          rule: "groovy_unbounded_loop",
          ref: `script:${script.path}`,
          line: lineAt(src, at),
          message: `${script.path} line ${lineAt(src, at)} loops with no way out: nothing in the loop breaks, returns or throws`,
          excerpt: lineText(at),
          key: `loop|${script.path}|${lineAt(src, at)}`,
        });
      }
      const logs = messageLogVariables(src);
      const logCall =
        /\b([A-Za-z_]\w*)\s*\??\.\s*(addAttachmentAsString|setStringProperty|addCustomHeaderProperty|info|debug|warn|error|trace)\s*\(|\bprintln\s*\(/g;
      for (const m of masked.matchAll(logCall)) {
        if (m[1] && !logs.has(m[1]) && !/^(log|logger|LOG|LOGGER)$/.test(m[1])) continue;
        const open = (m.index as number) + m[0].length - 1;
        const args = splitArguments(argumentsAt(src, masked, open));
        // The logged value: an attachment's or property's content, a log call's whole message.
        const value =
          m[2] === undefined || /^(info|debug|warn|error|trace)$/.test(m[2])
            ? args.join(",")
            : (args[1] ?? "");
        const hit = personalData(value);
        if (!hit) continue;
        const at = m.index as number;
        this.add({
          severity: "WARN",
          rule: "groovy_personal_data_log",
          ref: `script:${script.path}`,
          line: lineAt(src, at),
          message: `${script.path} line ${lineAt(src, at)} writes personal data (${hit}) to the message processing log, where anyone who monitors messages can read it`,
          excerpt: lineText(at),
          key: `pii|${script.path}|${lineAt(src, at)}`,
        });
      }
    }
  }

  /** Rule 9. */
  parameters(): void {
    for (const issue of validateParameters(this.iflow, this.ctx.target)) {
      const missing =
        issue.problem === "missing" || (issue.problem === "placeholder" && issue.required === true);
      this.add({
        severity: missing ? "BLOCK" : "WARN",
        rule: missing ? "parameter_missing" : "parameter_invalid",
        ref: `param:${issue.name}`,
        message:
          issue.problem === "missing"
            ? `{{${issue.name}}} has no value for ${this.ctx.target.name}, and the archive ships none: the iFlow can't run there as configured`
            : issue.problem === "placeholder"
              ? `{{${issue.name}}} still holds the sample's placeholder for ${this.ctx.target.name}: set a real value in the parameter manager`
              : issue.message,
        excerpt:
          issue.kind === "credential" || issue.value === undefined
            ? undefined
            : `${issue.name} = ${issue.value}`,
        key: `param|${issue.name}`,
      });
    }
  }

  /** Rule 10. */
  mappings(): void {
    const before = this.ctx.deployed;
    if (!before) return;
    const covered = new Set((this.ctx.regressionCases ?? []).flatMap((c) => c.mappings));
    for (const path of this.iflow.mappings) {
      const was = before.mappings.includes(path) ? (before.hashes?.[path] ?? "") : undefined;
      const now = this.iflow.hashes?.[path] ?? "";
      const changed = was === undefined || (was !== "" && now !== "" && was !== now);
      if (!changed || covered.has(path)) continue;
      this.add({
        severity: "WARN",
        rule: "mapping_without_regression",
        ref: `mapping:${path}`,
        message: `${path} ${was === undefined ? "is new" : "changed"} since version ${before.version}, and no regression case runs it`,
        key: `map|${path}`,
      });
    }
  }

  run(): Finding[] {
    this.nonProductionEndpoint();
    this.payloadLogging();
    this.hardcodedCredentials();
    this.exceptionSubprocess();
    this.csrf();
    this.retriesAndTimeouts();
    this.adapterVersions();
    this.groovy();
    this.parameters();
    this.mappings();
    const object = iflowKey(this.iflow);
    const rank = { BLOCK: 0, WARN: 1, INFO: 2 } as const;
    return this.out
      .map(
        (f): Finding => ({
          check: "cpi_rules",
          rule: f.rule,
          severity: f.severity,
          object,
          line: f.line,
          ref: f.ref,
          message: f.message,
          fingerprint: `${f.rule}|${f.key}`,
          excerpt: f.excerpt,
        }),
      )
      .sort((a, b) => rank[a.severity] - rank[b.severity] || (a.ref ?? "").localeCompare(b.ref ?? ""));
  }
}

/** Runs the 10 CPI rules on one iFlow for its target environment. */
export function checkIflow(iflow: IflowModel, ctx: CpiRuleContext): Finding[] {
  return new CpiRules(iflow, ctx).run();
}

/** An adapter's endpoint as the target resolves it, for the UI. */
export function adapterEndpoint(a: IflowAdapter, iflow: IflowModel, env: CpiEnvironment): string | undefined {
  for (const [k, raw] of Object.entries(a.properties))
    if (ENDPOINT_PROPERTY.test(k) && raw !== "") return resolveValue(raw, iflow, env).value;
  return a.address ? resolveValue(a.address, iflow, env).value : undefined;
}
