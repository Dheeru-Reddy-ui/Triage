/**
 * The model of an SAP Cloud Integration iFlow (plan P2, extended in P11): its adapters, steps,
 * processes, scripts, mappings, externalized parameters and references to security material. The
 * ingest package reads it from an iFlow archive; the CPI rules, the semantic diff and the parameter
 * manager (M6) read it here, so the engine stays free of parsing.
 */

export interface IflowAdapter {
  id: string;
  /** Adapter label on the message flow, e.g. "HTTPS". */
  name: string;
  direction: "sender" | "receiver";
  /** `ComponentType`: HTTPS, SOAP, HTTP, OData, SFTP, Mail, IDOC, ProcessDirect, JMS, … */
  type: string;
  /** Sender or receiver participant name. */
  participant: string;
  properties: Record<string, string>;
  address?: string | undefined;
}

/** A looping process call's limit and condition (`standardLoopCharacteristics`). */
export interface IflowLoop {
  /** `loopMaximum`; undefined when the model sets none. */
  maximum?: number | undefined;
  condition?: string | undefined;
}

export interface IflowStep {
  id: string;
  name: string;
  /** BPMN element: callActivity, serviceTask, exclusiveGateway, startEvent, … */
  element: string;
  /** Process the step belongs to. */
  process: string;
  activityType?: string | undefined;
  properties: Record<string, string>;
  loop?: IflowLoop | undefined;
}

/** An integration process (run by a participant) or a local one (called from another process). */
export interface IflowProcess {
  id: string;
  name: string;
  main: boolean;
}

export interface IflowScript {
  path: string;
  language: "groovy" | "javascript";
  source: string;
}

export interface SecurityRef {
  /** Property key, e.g. credentialName, privateKeyAlias. */
  key: string;
  /** Name of the security material, or the `{{parameter}}` that holds it. */
  name: string;
  /** Adapter or step id. */
  where: string;
}

export interface IflowModel {
  /** Bundle-SymbolicName. */
  id: string;
  name: string;
  version: string;
  description?: string | undefined;
  /** Path of the BPMN file inside the archive. */
  file: string;
  /** Integration flow properties (collaboration level): log level, server trace, … */
  properties: Record<string, string>;
  adapters: IflowAdapter[];
  steps: IflowStep[];
  /** Absent in catalogs built before P11. */
  processes?: IflowProcess[] | undefined;
  scripts: IflowScript[];
  /** Message mappings, XSLT and operation mappings. */
  mappings: string[];
  /** Every other resource: schemas, WSDL, EDMX, value mappings, … */
  resources: string[];
  /** Content hash of each script, mapping and resource, by path (absent before P11). */
  hashes?: Record<string, string> | undefined;
  /** Externalized parameter values shipped in the archive (`parameters.prop`). */
  parameters: Record<string, string>;
  /** Parameters the model references as `{{name}}`, sorted. */
  parameterRefs: string[];
  securityRefs: SecurityRef[];
}

export interface ValueMappingModel {
  id: string;
  name: string;
  version: string;
  /** Value mapping groups (one per mapped value set). */
  groups: number;
}

/** The object key an iFlow has in a change set: `IFLW:<id>`. */
export const iflowKey = (iflow: Pick<IflowModel, "id">) => `IFLW:${iflow.id}`;

/** `{{name}}` placeholders in a value, in order. */
export const PARAMETER_REF = /\{\{([^{}]+)\}\}/g;

export function parameterRefsIn(value: string): string[] {
  return [...value.matchAll(PARAMETER_REF)].map((m) => (m[1] as string).trim());
}

/** An iFlow as a scenario or fixture writes it: the model with every list and map optional. */
export type IflowSpec = Pick<IflowModel, "id"> &
  Partial<Omit<IflowModel, "id" | "adapters" | "steps" | "scripts">> & {
    adapters?: Array<Partial<IflowAdapter> & Pick<IflowAdapter, "id" | "type" | "direction">>;
    steps?: Array<Partial<IflowStep> & Pick<IflowStep, "id">>;
    scripts?: Array<Partial<IflowScript> & Pick<IflowScript, "path" | "source">>;
  };

const SECURITY_KEY =
  /^(credentialName|credential_name|privateKeyAlias|alias|odataCertAuthPrivateKeyAlias|keyAlias|publicKeyAlias)$/;

/** Fills in what a spec leaves out: names, the main process, parameter and security references. */
export function normalizeIflow(spec: IflowSpec): IflowModel {
  const adapters: IflowAdapter[] = (spec.adapters ?? []).map((a) => ({
    name: a.type,
    participant: a.direction === "sender" ? "Sender" : "Receiver",
    properties: {},
    ...a,
  }));
  const steps: IflowStep[] = (spec.steps ?? []).map((s) => ({
    name: s.id,
    element: "callActivity",
    process: "Integration Process",
    properties: {},
    ...s,
  }));
  const scripts: IflowScript[] = (spec.scripts ?? []).map((s) => ({
    language: s.path.endsWith(".js") ? "javascript" : "groovy",
    ...s,
  }));
  const processes =
    spec.processes ??
    (() => {
      const called = new Set(steps.map((s) => s.properties.processId).filter(Boolean));
      const names = [...new Set(["Integration Process", ...steps.map((s) => s.process)])];
      return names.map((name, k) => {
        const id = `Process_${k + 1}`;
        return { id, name, main: !called.has(id) && !called.has(name) };
      });
    })();
  const properties = spec.properties ?? {};
  const refs = new Set<string>();
  const security: SecurityRef[] = [];
  const scan = (p: Record<string, string>, where: string) => {
    for (const [k, v] of Object.entries(p)) {
      for (const r of parameterRefsIn(v)) refs.add(r);
      if (SECURITY_KEY.test(k) && v !== "") security.push({ key: k, name: v, where });
    }
  };
  scan(properties, "iflow");
  for (const a of adapters) scan(a.properties, a.id);
  for (const s of steps) scan(s.properties, s.id);
  return {
    name: spec.id,
    version: "1.0.0",
    file: `src/main/resources/scenarioflows/integrationflow/${spec.id}.iflw`,
    mappings: [],
    resources: [],
    parameters: {},
    ...spec,
    properties,
    adapters,
    steps,
    scripts,
    processes,
    parameterRefs: spec.parameterRefs ?? [...refs].sort(),
    securityRefs: spec.securityRefs ?? security,
  };
}
