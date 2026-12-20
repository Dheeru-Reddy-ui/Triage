/**
 * Integration Suite and BTP governance (plan P11, M6, ADR-029): what the Integration screens read and
 * change.
 *
 * - The parameter manager holds each iFlow's externalized parameters per stage. A workspace's values
 *   replace what the stage's tenant holds, and every review of an iFlow package sees them.
 * - A business change is the transports, iFlow packages and MTAs of one ticket. It is ready for a
 *   stage when none of them blocks there.
 * - Each artifact lists its versions, what every stage runs and the changes that carry it.
 */
import {
  adapterEndpoint,
  artifactOfChange,
  type ChangeSet,
  contractsOf,
  cpiEnvironment,
  type Decision,
  deployedVersion,
  diffIflow,
  type GateResult,
  type IflowChange,
  type IflowModel,
  INTEGRATION_TYPES,
  type IntegrationArtifactRef,
  iflowOf,
  isIntegrationChange,
  type Landscape,
  type MtaModel,
  type ObjectVersion,
  type ParameterDrift,
  type ParameterKind,
  parameterDrift,
  parameterKind,
  parameterRefsIn,
  parameterUsages,
  parameterValue,
  type ReviewRequest,
  reviewIntegration,
  type ValueSource,
  validateParameters,
} from "@triage/core";
import { appendAudit, type Db, schema, type Tx, withWorkspace } from "@triage/db";
import { and, asc, eq } from "drizzle-orm";
import { ServiceError } from "../errors";
import type { Actor } from "../releases/service";

export * from "./backups";

const { integrationParameters } = schema;

export type IntegrationType = "IFLW" | "MTAR" | "EDMX";
const typeOf = (key: string) => key.slice(0, 4) as IntegrationType;
const nameOf = (key: string) => key.slice(5);
const isIntegration = (key: string) => INTEGRATION_TYPES.has(key.slice(0, 4));

// ---------------------------------------------------------------------------------------------
// The parameter manager

export interface ParameterValue {
  iflow: string;
  system: string;
  key: string;
  value: string;
  updatedBy: string;
  updatedByName: string | null;
  updatedAt: Date;
}

/** This workspace's parameter manager values, of one iFlow or all. */
export async function parameterValues(
  db: Db,
  workspaceId: string,
  iflow?: string,
): Promise<ParameterValue[]> {
  return withWorkspace(db, workspaceId, (tx) => readParameterValues(tx, workspaceId, iflow));
}

/** The same, inside a workspace transaction. */
export async function readParameterValues(
  tx: Tx,
  workspaceId: string,
  iflow?: string,
): Promise<ParameterValue[]> {
  const p = integrationParameters;
  const rows = await tx
    .select()
    .from(p)
    .where(iflow ? and(eq(p.workspaceId, workspaceId), eq(p.iflow, iflow)) : eq(p.workspaceId, workspaceId))
    .orderBy(asc(p.iflow), asc(p.system), asc(p.key));
  return rows.map((r) => ({
    iflow: r.iflow,
    system: r.system,
    key: r.key,
    value: r.value,
    updatedBy: r.updatedBy,
    updatedByName: r.updatedByName,
    updatedAt: r.updatedAt,
  }));
}

/** The landscape with the parameter manager's values in place of what each stage's tenant holds. */
export function withParameters(L: Landscape, values: readonly ParameterValue[]): Landscape {
  if (values.length === 0) return L;
  const state = { ...L.state };
  for (const r of values) {
    const st = state[r.system];
    if (!st) continue;
    const integration = st.integration ?? {};
    const parameters = integration.parameters ?? {};
    state[r.system] = {
      ...st,
      integration: {
        ...integration,
        parameters: { ...parameters, [r.iflow]: { ...(parameters[r.iflow] ?? {}), [r.key]: r.value } },
      },
    };
  }
  return { ...L, state };
}

/** The gate's review of an iFlow package or MTA with this workspace's parameter values in place. */
export async function integrationGate(
  db: Db,
  workspaceId: string,
  L: Landscape,
  req: ReviewRequest,
): Promise<GateResult> {
  return reviewIntegration(withParameters(L, await parameterValues(db, workspaceId)), req);
}

/** Every version of an iFlow the landscape has, newest last. */
function iflowVersions(L: Landscape, iflowId: string): Array<{ ver: ObjectVersion; model: IflowModel }> {
  const obj = L.objects.find((o) => o.key === `IFLW:${iflowId}`);
  return (obj?.versions ?? []).flatMap((ver) => {
    const model = iflowOf(ver);
    return model ? [{ ver, model }] : [];
  });
}

/** A credential parameter names a security artifact on the tenant (a User Credentials alias). */
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
const SHAPES: Partial<Record<ParameterKind, [RegExp, string]>> = {
  endpoint: [/^([a-z][a-z0-9+.-]*:\/\/[^\s/]+\S*|\/\S*)$/i, "a URL (https://host/path) or a path"],
  host: [/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i, "a host name"],
  path: [/^\/\S*$/, "a path starting with /"],
  number: [/^-?\d+(\.\d+)?$/, "a number"],
  flag: [/^(true|false|0|1|yes|no|on|off)$/i, "true or false"],
  name: [/^\S+$/, "a name without spaces"],
};

/** Control characters other than tab, line feed and carriage return. */
const hasControl = (v: string) =>
  [...v].some((ch) => {
    const c = ch.codePointAt(0) ?? 0;
    return (c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 127;
  });

export interface SetParameterInput {
  iflow: string;
  system: string;
  key: string;
  /** Null: back to what the stage's tenant holds. */
  value: string | null;
}

/**
 * Sets one parameter for one stage. The value must be what the iFlow's properties expect: a URL for
 * an endpoint, true or false for a switch, and for a credential the name of the security artifact
 * that holds it. A secret itself is refused: the manager holds no passwords.
 */
export async function setParameter(
  db: Db,
  workspaceId: string,
  actor: Actor,
  L: Landscape,
  input: SetParameterInput,
): Promise<void> {
  const versions = iflowVersions(L, input.iflow);
  if (versions.length === 0) throw new ServiceError(404, `no iFlow ${input.iflow}`, "not_found");
  if (!L.systems.some((s) => s.sid === input.system))
    throw new ServiceError(404, `no system ${input.system}`, "not_found");
  const using = versions.filter((x) => x.model.parameterRefs.includes(input.key));
  const latest = using.at(-1)?.model;
  if (!latest) throw new ServiceError(404, `${input.iflow} has no parameter ${input.key}`, "not_found");
  const kind = parameterKind(latest, input.key);
  const value = input.value;
  if (value !== null) {
    if (value.length > 2000 || hasControl(value))
      throw new ServiceError(
        400,
        `${input.key}: the value is too long or holds control characters`,
        "invalid",
      );
    if (kind === "credential" && !ALIAS.test(value.trim()))
      throw new ServiceError(
        400,
        `${input.key} holds the name of a security artifact deployed on the tenant (a credential alias), never the secret itself`,
        "invalid",
      );
    const shape = SHAPES[kind];
    if (shape && !shape[0].test(value.trim()))
      throw new ServiceError(400, `${input.key} expects ${shape[1]}`, "invalid");
  }
  const p = integrationParameters;
  await withWorkspace(db, workspaceId, async (tx) => {
    const where = and(
      eq(p.workspaceId, workspaceId),
      eq(p.iflow, input.iflow),
      eq(p.system, input.system),
      eq(p.key, input.key),
    );
    const [before] = await tx.select().from(p).where(where).limit(1);
    if (value === null) {
      if (!before) return;
      await tx.delete(p).where(where);
    } else if (before)
      await tx
        .update(p)
        .set({ value: value.trim(), updatedBy: actor.id, updatedByName: actor.name, updatedAt: new Date() })
        .where(where);
    else
      await tx.insert(p).values({
        workspaceId,
        iflow: input.iflow,
        system: input.system,
        key: input.key,
        value: value.trim(),
        updatedBy: actor.id,
        updatedByName: actor.name,
      });
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: value === null ? "integration.parameter_cleared" : "integration.parameter_set",
      subjectType: "iflow",
      subjectId: input.iflow,
      data: {
        system: input.system,
        key: input.key,
        kind,
        before: before?.value ?? null,
        after: value?.trim() ?? null,
      },
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Artifacts

export interface ArtifactStage {
  system: string;
  role: string;
  v?: number | undefined;
  version?: string | undefined;
}

export interface ArtifactChange {
  id: string;
  kind: ChangeSet["kind"];
  ticket?: string | undefined;
  description: string;
  author: string;
  status: ChangeSet["status"];
  /** The artifact's version the change ships. */
  v: number;
  version?: string | undefined;
  /** The release item it ships as (iFlow packages and MTAs). */
  artifact?: IntegrationArtifactRef | undefined;
}

export interface IntegrationArtifact {
  key: string;
  type: IntegrationType;
  id: string;
  name: string;
  /** The CPI package or MTA it ships in. */
  package?: string | undefined;
  versions: Array<{ v: number; version?: string | undefined }>;
  stages: ArtifactStage[];
  changes: ArtifactChange[];
}

/** A version's label: the iFlow's or the MTA's version; an OData contract's services. */
export function versionLabel(key: string, ver: ObjectVersion | undefined): string | undefined {
  if (!ver) return undefined;
  if (typeOf(key) === "IFLW") return iflowOf(ver)?.version;
  if (typeOf(key) === "MTAR") return (ver.meta?.mta as MtaModel | undefined)?.version;
  return undefined;
}

function displayName(key: string, ver: ObjectVersion | undefined): string {
  if (typeOf(key) === "IFLW") return iflowOf(ver)?.name ?? nameOf(key);
  if (typeOf(key) === "MTAR") return (ver?.meta?.mta as MtaModel | undefined)?.description ?? nameOf(key);
  const services = contractsOf(ver).map((c) => c.service);
  return services.length ? services.join(", ") : nameOf(key);
}

function changeOf(L: Landscape, cs: ChangeSet, key: string): ArtifactChange {
  const item = cs.items.find((i) => i.key === key);
  const ver = L.objects.find((o) => o.key === key)?.versions.find((v) => v.v === item?.v);
  return {
    id: cs.id,
    kind: cs.kind,
    ticket: cs.ticket,
    description: cs.description,
    author: cs.author,
    status: cs.status,
    v: item?.v ?? 0,
    version: versionLabel(key, ver),
    artifact: artifactOfChange(L, cs),
  };
}

/** Every iFlow, MTA and OData contract in the landscape, with what each stage runs. */
export function integrationArtifacts(L: Landscape): IntegrationArtifact[] {
  const order: Record<IntegrationType, number> = { IFLW: 0, MTAR: 1, EDMX: 2 };
  return L.objects
    .filter((o) => isIntegration(o.key))
    .map((o) => {
      const touching = L.transports.filter((cs) => cs.items.some((i) => i.key === o.key));
      const latest = o.versions.at(-1);
      return {
        key: o.key,
        type: typeOf(o.key),
        id: nameOf(o.key),
        name: displayName(o.key, latest),
        package: touching.map((cs) => artifactOfChange(L, cs)?.ref).find((r) => r !== undefined),
        versions: o.versions.map((v) => ({ v: v.v, version: versionLabel(o.key, v) })),
        stages: L.systems.map((s) => {
          const ver = deployedVersion(L, s.sid, o.key);
          return { system: s.sid, role: s.role, v: ver?.v, version: versionLabel(o.key, ver) };
        }),
        changes: touching.map((cs) => changeOf(L, cs, o.key)),
      };
    })
    .sort((a, b) => order[a.type] - order[b.type] || a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------------------------------------
// One iFlow: its model, parameters per stage and what its change does

export interface ParameterCell {
  system: string;
  role: string;
  value?: string | undefined;
  /** manager: set in this workspace's parameter manager; environment: what the tenant holds. */
  source: "manager" | ValueSource;
  updatedByName?: string | null | undefined;
  updatedAt?: string | undefined;
  issue?: { problem: string; message: string; required?: boolean | undefined } | undefined;
}

export interface ParameterRow {
  name: string;
  kind: ParameterKind;
  /** The adapters and steps whose properties reference it. */
  usedIn: string[];
  /** The value the archive ships. */
  shipped?: string | undefined;
  cells: ParameterCell[];
}

export interface AdapterView {
  id: string;
  type: string;
  direction: "sender" | "receiver";
  participant: string;
  version?: string | undefined;
  /** As the model writes it, `{{parameters}}` and all. */
  address?: string | undefined;
  /** What it resolves to in each stage. */
  endpoints: Array<{ system: string; value?: string | undefined }>;
}

export interface IflowView {
  artifact: IntegrationArtifact;
  /** The version shown: the newest change's, else the latest. */
  v: number;
  version: string;
  name: string;
  change?: ArtifactChange | undefined;
  adapters: AdapterView[];
  steps: number;
  scripts: string[];
  mappings: string[];
  parameters: ParameterRow[];
  drift: ParameterDrift[];
  /** What the change does to the version the target runs. */
  diff?: { system: string; from: number; to: number; changes: IflowChange[] } | undefined;
}

/**
 * One iFlow as the parameter manager shows it. `L` already holds the manager's values
 * (`withParameters`); `values` says which ones the manager set.
 */
export function iflowView(
  L: Landscape,
  values: readonly ParameterValue[],
  iflowId: string,
  target?: string,
): IflowView {
  const key = `IFLW:${iflowId}`;
  const artifact = integrationArtifacts(L).find((a) => a.key === key);
  const versions = iflowVersions(L, iflowId);
  if (!artifact || versions.length === 0) throw new ServiceError(404, `no iFlow ${iflowId}`, "not_found");
  const change =
    [...artifact.changes].reverse().find((c) => c.status === "released") ?? artifact.changes.at(-1);
  const shown = versions.find((x) => x.ver.v === change?.v) ?? (versions.at(-1) as (typeof versions)[number]);
  const iflow = shown.model;
  const envs = L.systems.map((s) => cpiEnvironment(L, s.sid, iflowId));
  const own = new Map(values.filter((r) => r.iflow === iflowId).map((r) => [`${r.system}|${r.key}`, r]));
  const issues = new Map(
    envs.map((e) => [e.name, new Map(validateParameters(iflow, e).map((i) => [i.name, i]))]),
  );
  const usages = parameterUsages(iflow);
  const parameters: ParameterRow[] = iflow.parameterRefs.map((name) => ({
    name,
    kind: parameterKind(iflow, name),
    usedIn: [...new Set(usages.filter((u) => parameterRefsIn(u.raw).includes(name)).map((u) => u.where))],
    shipped: iflow.parameters[name] || undefined,
    cells: envs.map((env) => {
      const v = parameterValue(iflow, env, name);
      const mine = own.get(`${env.name}|${name}`);
      const issue = issues.get(env.name)?.get(name);
      return {
        system: env.name,
        role: env.role,
        value: v.value,
        source: mine ? "manager" : v.source,
        updatedByName: mine?.updatedByName,
        updatedAt: mine?.updatedAt.toISOString(),
        issue: issue
          ? { problem: issue.problem, message: issue.message, required: issue.required }
          : undefined,
      };
    }),
  }));
  const deployed = Object.fromEntries(
    L.systems.flatMap((s) => {
      const d = L.state[s.sid]?.integration?.deployed?.[iflowId];
      return d ? [[s.sid, d]] : [];
    }),
  );
  let diff: IflowView["diff"];
  const stage = target ?? L.systems.find((s) => s.role === "PRD")?.sid;
  if (stage) {
    const running = deployedVersion(L, stage, key);
    const before = iflowOf(running);
    if (running && before && running.v !== shown.ver.v)
      diff = { system: stage, from: running.v, to: shown.ver.v, changes: diffIflow(before, iflow) };
  }
  return {
    artifact,
    v: shown.ver.v,
    version: iflow.version,
    name: iflow.name,
    change,
    adapters: iflow.adapters.map((a) => ({
      id: a.id,
      type: a.type,
      direction: a.direction,
      participant: a.participant,
      version: a.properties.componentVersion,
      address:
        Object.entries(a.properties).find(([k]) =>
          /^(address|httpAddressWithoutQuery|urlPath)$/.test(k),
        )?.[1] ?? a.address,
      endpoints: envs.map((env) => ({ system: env.name, value: adapterEndpoint(a, iflow, env) })),
    })),
    steps: iflow.steps.length,
    scripts: iflow.scripts.map((s) => s.path),
    mappings: iflow.mappings,
    parameters,
    drift: parameterDrift(iflow, envs, deployed),
    diff,
  };
}

// ---------------------------------------------------------------------------------------------
// Business changes

export interface BusinessChangeMember {
  change: string;
  kind: ChangeSet["kind"];
  description: string;
  author: string;
  status: ChangeSet["status"];
  /** The release item it ships as: the transport itself, or a CPI package or MTA with its version. */
  item: { kind: "transport" | IntegrationArtifactRef["kind"]; ref: string; version?: string | undefined };
  objects: string[];
}

export interface BusinessChange {
  /** The ticket. */
  id: string;
  title: string;
  members: BusinessChangeMember[];
  /** Members by kind: transports, iFlow packages, MTAs. */
  counts: Record<ChangeSet["kind"], number>;
}

const KIND_ORDER: Record<ChangeSet["kind"], number> = { transport: 0, iflow: 1, mta: 2 };

/**
 * The business changes of a landscape: the changes of one ticket, when there are two or more of them
 * and at least one is an iFlow package or an MTA (transports alone are TMS's to group and sequence).
 * Transports come first, then iFlow packages, then MTAs: the order a release deploys them in.
 */
export function businessChanges(L: Landscape): BusinessChange[] {
  const byTicket = new Map<string, ChangeSet[]>();
  for (const cs of L.transports) {
    if (!cs.ticket) continue;
    const list = byTicket.get(cs.ticket) ?? [];
    list.push(cs);
    byTicket.set(cs.ticket, list);
  }
  const out: BusinessChange[] = [];
  for (const [ticket, list] of byTicket) {
    if (list.length < 2 || list.every((cs) => cs.kind === "transport")) continue;
    const members = [...list]
      .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id.localeCompare(b.id))
      .map((cs): BusinessChangeMember => {
        const artifact = artifactOfChange(L, cs);
        return {
          change: cs.id,
          kind: cs.kind,
          description: cs.description,
          author: cs.author,
          status: cs.status,
          item: artifact
            ? { kind: artifact.kind, ref: artifact.ref, version: artifact.version }
            : { kind: "transport", ref: cs.id },
          objects: cs.items.map((i) => i.key),
        };
      });
    const counts = { transport: 0, iflow: 0, mta: 0 };
    for (const m of members) counts[m.kind]++;
    out.push({ id: ticket, title: members[0]?.description ?? ticket, members, counts });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** The business change a change belongs to, if any. */
export function businessChangeOf(L: Landscape, change: string): BusinessChange | undefined {
  return businessChanges(L).find((b) => b.members.some((m) => m.change === change));
}

export interface MemberReadiness extends BusinessChangeMember {
  /** Undefined: a transport no one has reviewed for the stage yet. */
  decision?: Decision | undefined;
  reviewId?: string | undefined;
  reviewedAt?: string | undefined;
  /** BLOCK and WARN findings. */
  findings: number;
  blockers: string[];
}

export interface BusinessChangeReadiness extends BusinessChange {
  target: string;
  /** BLOCK if any member blocks; undefined while a transport waits for its review. */
  decision?: Decision | undefined;
  ready: boolean;
  members: MemberReadiness[];
}

/**
 * Whether a business change can go to a stage. iFlow packages and MTAs are reviewed here, with the
 * workspace's parameter values; a transport takes its latest review for the stage.
 */
export function businessChangeReadiness(
  L: Landscape,
  bc: BusinessChange,
  target: string,
  latest: ReadonlyMap<string, { id: string; decision: string; at: string }>,
): BusinessChangeReadiness {
  const rank: Record<Decision, number> = { PASS: 0, WARN: 1, BLOCK: 2 };
  let decision = "PASS" as Decision;
  let pending = false;
  const members = bc.members.map((m): MemberReadiness => {
    const cs = L.transports.find((t) => t.id === m.change);
    if (cs && isIntegrationChange(cs)) {
      const gate = reviewIntegration(L, { change: m.change, target });
      if (rank[gate.decision] > rank[decision]) decision = gate.decision;
      return {
        ...m,
        decision: gate.decision,
        findings: gate.findings.filter((f) => f.severity !== "INFO").length,
        blockers: gate.findings
          .filter((f) => f.severity === "BLOCK")
          .map((f) => `${f.rule ?? f.check}: ${f.message}`),
      };
    }
    const r = latest.get(m.change);
    if (!r) {
      pending = true;
      return { ...m, findings: 0, blockers: [] };
    }
    const d = r.decision as Decision;
    if (rank[d] > rank[decision]) decision = d;
    return { ...m, decision: d, reviewId: r.id, reviewedAt: r.at, findings: 0, blockers: [] };
  });
  const final: Decision | undefined = decision === "BLOCK" ? "BLOCK" : pending ? undefined : decision;
  return { ...bc, target, decision: final, ready: final !== undefined && final !== "BLOCK", members };
}
