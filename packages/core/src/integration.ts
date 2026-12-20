/**
 * The integration review (plan P11, M6): a CPI package or an MTA reviewed against the stage it is
 * headed to, the way the gate reviews a transport. Each item is compared with the version the stage
 * runs now:
 *
 * - IFLW: the 10 CPI rules, with the stage's parameter values (`cpi_rules`)
 * - MTAR: the MTA diff and the descriptor's own checks (`mta_diff`)
 * - EDMX: the OData contract diff of every service in it, from EDMX or CDS (`odata_contract`)
 *
 * Object versions carry parsed models in `meta` (ingest's `prepareIntegration` turns text into
 * models): `iflow` (an IflowSpec), `mta` (MtaModel) with `files` (xs-security.json and the like),
 * `edmx` (EdmxModel), `cds` (CdsModel[]) or `contracts` (Contract[]).
 */
import { type Contract, diffContract } from "./btp/contract";
import { contractsFromCds } from "./btp/from-cds";
import { contractFromEdmx } from "./btp/from-edmx";
import type { CdsModel, EdmxModel, MtaModel } from "./btp/model";
import { diffMta } from "./btp/mta";
import { type IflowModel, type IflowSpec, normalizeIflow } from "./cpi/model";
import type { CpiEnvironment } from "./cpi/params";
import { checkIflow } from "./cpi/rules";
import { decisionRank } from "./model/decision";
import type {
  ChangeSet,
  Decision,
  Finding,
  GateResult,
  Landscape,
  ObjectVersion,
  ReviewRequest,
} from "./model/types";

export const INTEGRATION_TYPES = new Set(["IFLW", "MTAR", "EDMX"]);

const key = (k: string) => k.slice(0, 4);

/** An iFlow package or MTA, or a transport that carries only integration artifacts (an OData contract). */
export function isIntegrationChange(cs: Pick<ChangeSet, "kind" | "items">): boolean {
  return (
    cs.kind !== "transport" ||
    (cs.items.length > 0 && cs.items.every((i) => INTEGRATION_TYPES.has(i.key.slice(0, 4))))
  );
}

/** What a release deploys: a CPI package or an MTA archive (M3, P8). */
export type IntegrationArtifactKind = "cpi_package" | "mta_archive";

export interface IntegrationArtifactRef {
  kind: IntegrationArtifactKind;
  /** The CPI package id or the MTA id. */
  ref: string;
  version?: string | undefined;
}

const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);

/**
 * The release item an iFlow package or MTA change ships as. Its package (`attributes.package`) or
 * MTA id defaults to the change id and the MTA descriptor's id; its version, to the version its
 * iFlow or MTA model carries.
 */
export function artifactOfChange(
  l: Pick<Landscape, "objects">,
  cs: ChangeSet,
): IntegrationArtifactRef | undefined {
  if (cs.kind === "transport") return undefined;
  const kind: IntegrationArtifactKind = cs.kind === "iflow" ? "cpi_package" : "mta_archive";
  let ref = text(cs.attributes.package) ?? text(cs.attributes.mta);
  let version = text(cs.attributes.version);
  for (const item of cs.items) {
    const ver = l.objects.find((o) => o.key === item.key)?.versions.find((v) => v.v === item.v);
    if (key(item.key) === "IFLW") version ??= text(iflowOf(ver)?.version);
    if (key(item.key) === "MTAR") {
      const m = ver?.meta?.mta as MtaModel | undefined;
      ref ??= text(m?.id);
      version ??= text(m?.version);
    }
  }
  return { kind, ref: ref ?? cs.id, version };
}

/** The change that ships a release item, when the landscape has one. */
export function changeOfArtifact(
  l: Pick<Landscape, "objects" | "transports">,
  a: IntegrationArtifactRef,
): ChangeSet | undefined {
  return l.transports.find((cs) => {
    const of = artifactOfChange(l, cs);
    return of?.kind === a.kind && of.ref === a.ref && (a.version === undefined || of.version === a.version);
  });
}

/** The CPI environment of a stage for one iFlow: its role, parameter values and tenant settings. */
export function cpiEnvironment(l: Landscape, sid: string, iflowId: string): CpiEnvironment {
  const system = l.systems.find((s) => s.sid === sid);
  const integ = l.state[sid]?.integration;
  return {
    name: sid,
    role: system?.role ?? "QAS",
    parameters: integ?.parameters?.[iflowId] ?? {},
    adapterMinimum: integ?.adapterMinimum,
    nonProductionHosts: integ?.nonProductionHosts,
  };
}

export function iflowOf(v: ObjectVersion | undefined): IflowModel | undefined {
  const spec = v?.meta?.iflow as IflowSpec | undefined;
  return spec ? normalizeIflow(spec) : undefined;
}

/** The OData contracts an EDMX object version describes. */
export function contractsOf(v: ObjectVersion | undefined): Contract[] {
  const meta = v?.meta ?? {};
  if (Array.isArray(meta.contracts)) return meta.contracts as Contract[];
  const service = typeof meta.service === "string" ? meta.service : undefined;
  if (meta.edmx && typeof meta.edmx === "object") return [contractFromEdmx(meta.edmx as EdmxModel, service)];
  if (Array.isArray(meta.cds)) {
    const all = contractsFromCds(meta.cds as CdsModel[]);
    return service ? all.filter((c) => c.service === service || c.service.endsWith(`.${service}`)) : all;
  }
  return [];
}

/** The version of an object a stage runs now, if any. */
export function deployedVersion(l: Landscape, sid: string, objectKey: string): ObjectVersion | undefined {
  const st = l.state[sid];
  const v = st?.objects[objectKey] ?? st?.all;
  if (!v) return undefined;
  return l.objects.find((o) => o.key === objectKey)?.versions.find((x) => x.v === v);
}

export function reviewIntegration(l: Landscape, req: ReviewRequest): GateResult {
  const t0 = Date.now();
  const cs = l.transports.find((t) => t.id === req.change);
  if (!cs) throw new Error(`Unknown change ${req.change}`);
  const findings: Finding[] = [];
  const envs = (id: string) => l.systems.map((s) => cpiEnvironment(l, s.sid, id));
  let checked = 0;
  for (const item of cs.items) {
    const type = key(item.key);
    if (!INTEGRATION_TYPES.has(type) || item.op === "delete") continue;
    const obj = l.objects.find((o) => o.key === item.key);
    const ver = obj?.versions.find((v) => v.v === item.v) ?? obj?.versions.at(-1);
    if (!ver) continue;
    checked++;
    const before = deployedVersion(l, req.target, item.key);
    if (type === "IFLW") {
      const iflow = iflowOf(ver);
      if (!iflow) continue;
      findings.push(
        ...checkIflow(iflow, {
          target: cpiEnvironment(l, req.target, iflow.id),
          environments: envs(iflow.id),
          deployed: before && before !== ver ? iflowOf(before) : undefined,
          regressionCases: l.state[req.target]?.integration?.regressionCases?.[iflow.id],
        }).map((f) => ({ ...f, object: item.key })),
      );
    } else if (type === "MTAR") {
      const after = ver.meta?.mta as MtaModel | undefined;
      if (!after) continue;
      const prev = before && before !== ver ? (before.meta?.mta as MtaModel | undefined) : undefined;
      const changes = diffMta(prev, after, {
        beforeFiles: before?.meta?.files as Record<string, string> | undefined,
        afterFiles: ver.meta?.files as Record<string, string> | undefined,
      });
      for (const c of changes)
        findings.push({
          check: "mta_diff",
          rule: c.rule,
          severity: c.severity,
          object: item.key,
          ref: c.path,
          message: c.message,
          fingerprint: `${c.rule}|${c.path}`,
          excerpt:
            c.before !== undefined || c.after !== undefined
              ? `${c.before ?? "–"} → ${c.after ?? "–"}`
              : undefined,
        });
    } else if (type === "EDMX") {
      if (!before || before === ver) continue; // a new service breaks no consumer
      const now = contractsOf(ver);
      for (const old of contractsOf(before)) {
        const next = now.find((c) => c.service === old.service);
        const changes = next
          ? diffContract(old, next)
          : [
              {
                rule: "service_removed" as const,
                severity: "BLOCK" as const,
                path: old.service,
                message: `Service ${old.service} is removed: every consumer of it fails`,
                before: undefined,
                after: undefined,
              },
            ];
        for (const c of changes)
          findings.push({
            check: "odata_contract",
            rule: c.rule,
            severity: c.severity,
            object: item.key,
            ref: `${old.service}/${c.path}`,
            message: c.message,
            fingerprint: `${c.rule}|${old.service}|${c.path}`,
            excerpt:
              c.before !== undefined || c.after !== undefined
                ? `${c.before ?? "–"} → ${c.after ?? "–"}`
                : undefined,
          });
      }
    }
  }
  let decision: Decision = "PASS";
  for (const f of findings)
    if (f.severity !== "INFO" && decisionRank(f.severity as Decision) > decisionRank(decision))
      decision = f.severity as Decision;
  return {
    policy: "v1",
    change: req.change,
    target: req.target,
    decision,
    findings,
    rc: 0,
    plannedOrder: [req.change],
    stats: { objectsChecked: checked, durationMs: Date.now() - t0 },
  };
}
