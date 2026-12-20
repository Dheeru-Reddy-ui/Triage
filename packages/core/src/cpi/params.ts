/**
 * Externalized parameters per environment (plan P11, M6). An iFlow references `{{name}}` in its
 * adapter and step properties; the archive ships values (`parameters.prop`, usually the developer's),
 * and the parameter manager holds a value per environment. Here: what a value resolves to in an
 * environment, whether each environment's values are valid, and where environments drift apart.
 */
import { type IflowModel, PARAMETER_REF, parameterRefsIn } from "./model";

export type EnvironmentRole = "DEV" | "QAS" | "PRD" | "SBX";

/** One environment an iFlow runs in, as the parameter manager and its tenant describe it. */
export interface CpiEnvironment {
  /** The stage's name as releases know it: its system (K4Q, K4P) or tenant. */
  name: string;
  role: EnvironmentRole;
  /** Values the parameter manager holds for this iFlow in this environment. */
  parameters: Record<string, string>;
  /**
   * The oldest adapter version the tenant still supports, by `type/direction` (`HTTPS/sender`) or by
   * type for both directions (`HTTP`).
   */
  adapterMinimum?: Record<string, string> | undefined;
  /** Hosts that belong to non-production systems; a leading dot matches a domain and its subdomains. */
  nonProductionHosts?: string[] | undefined;
}

export type ValueSource = "environment" | "archive" | "placeholder" | "none";

/**
 * A sample's placeholder, not a value: `<Your API Key>`, `<<SFTP Address>>:<<Port>>`, `host:port`,
 * `FILLED_BY_CUSTOMER`, `TBD`, `xxx`.
 */
export function isPlaceholder(v: string): boolean {
  const t = v.trim();
  // Markup (a Content Modifier's table, an XSLT snippet) is a value, not a `<placeholder>`.
  if (/<\/|\/>/.test(t)) return false;
  if (/<[^<>]*>/.test(t) || /^filled[_ ]by[_ ]customer\b/i.test(t)) return true;
  return /^(tbd|todo|xxx+|x+|n\/a|changeme|change_me|change-me|filled[_ ]by[_ ]customer|to be filled|your[_ -].*|host:port|smtp:port|host|port|hostname|server|url)$/i.test(
    t,
  );
}

/**
 * A parameter's value in an environment: the manager's (an explicit empty value counts), else the
 * one the archive ships. A placeholder is no value.
 */
export function parameterValue(
  iflow: Pick<IflowModel, "parameters">,
  env: Pick<CpiEnvironment, "parameters">,
  name: string,
): { value: string | undefined; source: ValueSource } {
  const own = env.parameters[name];
  if (own !== undefined)
    return isPlaceholder(own)
      ? { value: undefined, source: "placeholder" }
      : { value: own, source: "environment" };
  const shipped = iflow.parameters[name];
  if (shipped !== undefined && shipped !== "")
    return isPlaceholder(shipped)
      ? { value: undefined, source: "placeholder" }
      : { value: shipped, source: "archive" };
  return { value: undefined, source: "none" };
}

/** A property value with its `{{name}}` placeholders replaced; names with no value stay and are listed. */
export function resolveValue(
  value: string,
  iflow: Pick<IflowModel, "parameters">,
  env: Pick<CpiEnvironment, "parameters">,
): { value: string; missing: string[]; refs: string[] } {
  const missing: string[] = [];
  const refs = parameterRefsIn(value);
  const out = value.replace(PARAMETER_REF, (whole, raw: string) => {
    const v = parameterValue(iflow, env, raw.trim());
    if (v.value === undefined) {
      missing.push(raw.trim());
      return whole;
    }
    return v.value;
  });
  return { value: out, missing, refs };
}

export type ParameterKind = "endpoint" | "host" | "path" | "name" | "number" | "flag" | "credential" | "text";

/** Adapters whose address is a name on the tenant or a queue, not a URL. */
const NON_URL_ADAPTERS = /^(ProcessDirect|JMS|AMQP|Kafka|AS2|AS4|XI|SFTP|FTP|Mail|LDAP|DataStore)$/;
const URL_KEYS = /^(address|Address|url|URL|httpAddressWithoutQuery|serviceUrl|endpoint|Endpoint)$/;
const HOST_KEYS = /^(host|Host|server|Server|hostname|Hostname|proxyHost)$/;
const CREDENTIAL_KEYS =
  /(credential|Credential|alias|Alias|keystore|Keystore|password|Password|secret|Secret|token|Token|apiKey|ApiKey)/;
const FLAG_KEYS =
  /^(xsrfProtection|ServerTrace|useDeadLetterQueue|ExponentialBackoff|retryOn\w*|[iI]s[A-Z]\w*|[hH]as[A-Z]\w*|[uU]se[A-Z]\w*|[aA]llow[A-Z]\w*|\w*Enabled|enable\w*|Enable[A-Z]\w*)$/;
const NUMBER_KEYS =
  /(timeout|Timeout|TimeOut|interval|Interval|port|Port|size|Size|count|Count|maximum|Maximum|retryIteration|maxRetries|MaxRetries)/;

/** What a property expects, from its key and the adapter it belongs to. */
export function propertyKind(key: string, adapterType?: string, direction?: string): ParameterKind {
  if (CREDENTIAL_KEYS.test(key) && !/Url|URL|url/.test(key)) return "credential";
  if (FLAG_KEYS.test(key)) return "flag";
  if (key === "urlPath" && direction === "sender") return "path";
  // ProcessDirect and JMS addresses are names on the tenant: required, but not URLs.
  if (URL_KEYS.test(key)) return adapterType && NON_URL_ADAPTERS.test(adapterType) ? "name" : "endpoint";
  if (HOST_KEYS.test(key)) return "host";
  if (NUMBER_KEYS.test(key)) return "number";
  return "text";
}

interface Usage {
  key: string;
  raw: string;
  kind: ParameterKind;
  where: string;
  /** The adapter's or step's properties, for settings the check depends on. */
  props: Record<string, string>;
}

/** Every property that references parameters, with what it expects. */
export function parameterUsages(iflow: IflowModel): Usage[] {
  const out: Usage[] = [];
  const scan = (p: Record<string, string>, where: string, type?: string, direction?: string) => {
    for (const [key, raw] of Object.entries(p))
      if (raw.includes("{{"))
        out.push({ key, raw, kind: propertyKind(key, type, direction), where, props: p });
  };
  scan(iflow.properties, "iflow");
  for (const a of iflow.adapters) scan(a.properties, `adapter:${a.id}`, a.type, a.direction);
  for (const s of iflow.steps) scan(s.properties, `step:${s.id}`);
  return out;
}

const RANK: Record<ParameterKind, number> = {
  credential: 0,
  endpoint: 1,
  host: 2,
  path: 3,
  name: 4,
  flag: 5,
  number: 6,
  text: 7,
};

/**
 * What a parameter holds: the most specific kind among the properties that use it whole. One used only
 * inside a larger value (a Content Modifier's table row) takes the kind its own name suggests.
 */
export function parameterKind(iflow: IflowModel, name: string): ParameterKind {
  let best: ParameterKind = "text";
  for (const u of parameterUsages(iflow)) {
    const refs = parameterRefsIn(u.raw);
    if (!refs.includes(name)) continue;
    // A parameter that is only part of a value (`https://{{Host}}:{{Port}}`) is a host at most.
    const kind =
      u.raw.trim() === `{{${name}}}`
        ? u.kind
        : u.kind === "endpoint"
          ? "host"
          : u.kind === "credential"
            ? "credential"
            : "text";
    if (RANK[kind] < RANK[best]) best = kind;
  }
  return best === "text" ? propertyKind(name) : best;
}

export type ParameterProblem =
  "missing" | "placeholder" | "not_an_endpoint" | "not_a_host" | "not_a_path" | "not_a_number" | "not_a_flag";

export interface ParameterIssue {
  name: string;
  problem: ParameterProblem;
  kind: ParameterKind;
  value?: string | undefined;
  /** The property it was checked in. */
  where?: string | undefined;
  /** The property can't be left empty. */
  required?: boolean | undefined;
  message: string;
}

const isUrl = (v: string) => /^[a-z][a-z0-9+.-]*:\/\/[^\s/]+/i.test(v.trim()) || /^\/[^\s]*$/.test(v.trim());
const isHost = (v: string) =>
  /^([a-z0-9]([a-z0-9-]*[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i.test(v.trim()) ||
  /^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?$/.test(v.trim());
const isNumber = (v: string) => /^-?\d+(\.\d+)?$/.test(v.trim());
const isFlag = (v: string) => /^(true|false|0|1|yes|no|on|off)$/i.test(v.trim());

const CHECKS: Partial<Record<ParameterKind, [ParameterProblem, (v: string) => boolean, string]>> = {
  endpoint: ["not_an_endpoint", isUrl, "a URL"],
  host: ["not_a_host", isHost, "a host name"],
  path: ["not_a_path", (v) => v.trim().startsWith("/"), "a path starting with /"],
  number: ["not_a_number", isNumber, "a number"],
  flag: ["not_a_flag", isFlag, "true or false"],
};

/**
 * Whether a property can't be left empty: endpoints, hosts, paths and names always; a credential
 * only where the adapter authenticates with one (a private key alias may be empty: the tenant's
 * default key is used).
 */
function isRequired(u: Usage, iflow: IflowModel, env: CpiEnvironment): boolean {
  if (u.kind === "endpoint" || u.kind === "host" || u.kind === "path" || u.kind === "name") return true;
  if (u.kind !== "credential") return false;
  if (/privateKeyAlias|PrivateKeyAlias|CertAuthPrivateKeyAlias/.test(u.key)) return false;
  const method = Object.entries(u.props).find(([k]) =>
    /^authenticationMethod$|^AuthenticationMethod$|^authentication$/.test(k),
  )?.[1];
  if (method === undefined) return true;
  const resolved = resolveValue(method, iflow, env).value;
  return !/none|certificate|client.?cert|principal/i.test(resolved);
}

/**
 * Checks each parameter has a usable value in the environment, in every property that uses it: a
 * missing or placeholder value where an endpoint, host or credential is needed, and a resolved value
 * that isn't what the property expects. The whole resolved value is checked, so parameters that build
 * an address together (`https://{{Host}}:{{Port}}/x`) are checked as one URL.
 */
export function validateParameters(iflow: IflowModel, env: CpiEnvironment): ParameterIssue[] {
  const out = new Map<string, ParameterIssue>();
  const add = (issue: ParameterIssue) => {
    const had = out.get(issue.name);
    // A missing value matters more than a malformed one.
    if (!had || (had.problem !== "missing" && issue.problem === "missing")) out.set(issue.name, issue);
  };
  for (const u of parameterUsages(iflow)) {
    const refs = parameterRefsIn(u.raw);
    const required = isRequired(u, iflow, env);
    let complete = true;
    for (const name of refs) {
      const v = parameterValue(iflow, env, name);
      if (v.value !== undefined && !(required && v.value.trim() === "")) continue;
      complete = false;
      if (v.source === "placeholder")
        add({
          name,
          problem: "placeholder",
          kind: u.kind,
          where: u.where,
          required,
          message: `{{${name}}} still holds the sample's placeholder for ${env.name}`,
        });
      else if (required)
        add({
          name,
          problem: "missing",
          kind: u.kind,
          where: u.where,
          required,
          message: `{{${name}}} has no value for ${env.name}`,
        });
    }
    if (!complete) continue;
    const check = CHECKS[u.kind];
    if (!check) continue;
    const resolved = resolveValue(u.raw, iflow, env).value;
    // A value the flow builds at run time (`${property.host}/x`) can't be checked here.
    if (resolved.trim() === "" || resolved.includes("${") || check[1](resolved)) continue;
    for (const name of refs)
      add({
        name,
        problem: check[0],
        kind: u.kind,
        value: resolved,
        where: u.where,
        message: `${u.key} resolves to "${resolved}" in ${env.name}${refs.length > 1 ? ` (from ${refs.map((r) => `{{${r}}}`).join(", ")})` : ""}, which isn't ${check[2]}`,
      });
  }
  return [...out.values()];
}

export type ParameterDriftKind = "missing_here" | "same_endpoint" | "deployed_differs";

export interface ParameterDrift {
  name: string;
  kind: ParameterDriftKind;
  environment: string;
  /** The environment it is compared with, for `same_endpoint` and `missing_here`. */
  other?: string | undefined;
  value?: string | undefined;
  deployed?: string | undefined;
  message: string;
}

/**
 * Where environments drift apart: a parameter another environment sets and this one doesn't, a
 * production endpoint or host equal to a test environment's, and a tenant whose deployed configuration
 * differs from what the manager holds (`deployed`: each environment's values as last deployed).
 */
export function parameterDrift(
  iflow: IflowModel,
  envs: readonly CpiEnvironment[],
  deployed: Record<string, Record<string, string>> = {},
): ParameterDrift[] {
  const out: ParameterDrift[] = [];
  for (const name of iflow.parameterRefs) {
    const kind = parameterKind(iflow, name);
    for (const env of envs) {
      const here = env.parameters[name];
      const setElsewhere = envs.find(
        (o) => o !== env && o.parameters[name] !== undefined && o.parameters[name] !== "",
      );
      if ((here === undefined || here === "") && setElsewhere)
        out.push({
          name,
          kind: "missing_here",
          environment: env.name,
          other: setElsewhere.name,
          message: `${name} is set for ${setElsewhere.name} but not for ${env.name}, which falls back to the archive's value`,
        });
      if (env.role === "PRD" && (kind === "endpoint" || kind === "host") && here) {
        const twin = envs.find((o) => o.role !== "PRD" && o.parameters[name] === here);
        if (twin)
          out.push({
            name,
            kind: "same_endpoint",
            environment: env.name,
            other: twin.name,
            value: here,
            message: `${name} in ${env.name} is the same endpoint as in ${twin.name}: ${here}`,
          });
      }
      const live = deployed[env.name]?.[name];
      const want = parameterValue(iflow, env, name).value;
      if (live !== undefined && want !== undefined && live !== want)
        out.push({
          name,
          kind: "deployed_differs",
          environment: env.name,
          value: want,
          deployed: live,
          message: `${env.name}'s tenant runs ${name} = "${live}", but the manager holds "${want}"`,
        });
    }
  }
  return out;
}
