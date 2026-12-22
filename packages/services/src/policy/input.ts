/**
 * The release policy's input (rego/triage/release.rego describes it), from what TRiage knows about
 * a release: its row and manifest, its items as the landscape has them (authors, task owners,
 * objects and packages, tickets, customizing), the approvals the workflow counted, the change
 * calendar, and the gate's configuration.
 */
import {
  DEFAULT_CRITICAL_TABLES,
  DEFAULT_CUSTOMER_NAMESPACE,
  DEFAULT_TICKET_PATTERN,
  type LandscapeIndex,
  objectName,
  objectType,
} from "@triage/core";
import { schema, type Tx } from "@triage/db";
import type {
  PolicyApproval,
  PolicyCleanCore,
  PolicyEvidence,
  PolicyInput,
  PolicyItem,
  PolicyObject,
  PolicyPerson,
  PolicyPoint,
} from "@triage/policies";
import { freezeAt, type StageSpec } from "@triage/workflows/release";
import { and, asc, eq, inArray } from "drizzle-orm";
import { ServiceError } from "../errors";
import { calendarOf } from "../releases/calendar";
import type { Manifest } from "../releases/manifest";
import { personOf } from "./people";

const { releases, releaseItems, approvals, workspaces } = schema;

/** Object types outside ABAP's namespaces (the gate's check 7 skips them too). */
const NON_ABAP = new Set(["IFLW", "VALM", "MTAR", "EDMX"]);

const iso = (d: Date) => d.toISOString();

/** What a stored approval says about its signature (P9's passkey approvals). */
interface StoredAssertion {
  verified?: boolean;
  manifestHash?: string;
  credential?: string;
}

export async function isDemoWorkspace(tx: Tx, workspaceId: string): Promise<boolean> {
  const [w] = await tx
    .select({ demo: workspaces.demo })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return w?.demo ?? false;
}

export function landscapeOf(idx: LandscapeIndex): NonNullable<PolicyInput["landscape"]> {
  const c = idx.landscape.config;
  return {
    ticket_pattern: c.ticketPattern ?? DEFAULT_TICKET_PATTERN,
    critical_tables: c.criticalTables ?? DEFAULT_CRITICAL_TABLES,
    critical_objects: c.criticalObjects ?? [],
    protected_packages: c.protectedPackages ?? [],
    teams: c.teams ?? {},
  };
}

/** Clean-core levels of a transport's objects as it ships to a system (P10), by object key. */
export type CleanCoreLevels = (ref: string) => Map<string, PolicyCleanCore> | undefined;

export function itemsOf(
  idx: LandscapeIndex,
  rows: Array<{ kind: string; ref: string; title?: string | null }>,
  cleanCore?: CleanCoreLevels,
): PolicyItem[] {
  const customer = new RegExp(idx.landscape.config.customerNamespace ?? DEFAULT_CUSTOMER_NAMESPACE, "i");
  return rows.map((r) => {
    if (r.kind !== "transport") {
      const type = r.kind === "cpi_package" ? "IFLW" : "MTAR";
      return {
        ref: r.ref,
        kind: r.kind,
        ticket: null,
        description: r.title ?? null,
        author: null,
        owners: [],
        objects: [{ key: `${type}:${r.ref}`, type, name: r.ref, package: null }],
        tests: [],
      };
    }
    const t = idx.transports.get(r.ref);
    if (!t)
      return { ref: r.ref, kind: r.kind, ticket: null, author: null, owners: [], objects: [], tests: [] };
    const levels = cleanCore?.(t.id);
    const objects: PolicyObject[] = t.items.map((i) => {
      const type = objectType(i.key);
      const name = objectName(i.key);
      const standard = !NON_ABAP.has(type) && !name.startsWith("$") && !customer.test(name);
      const cc = levels?.get(i.key);
      return {
        key: i.key,
        type,
        name,
        package: idx.packageOf(i.key) ?? null,
        op: i.op,
        ...(standard ? { standard: true } : {}),
        ...(cc ? { clean_core: cc } : {}),
      };
    });
    return {
      ref: r.ref,
      kind: r.kind,
      ticket: t.ticket ?? null,
      description: t.description,
      author: t.author,
      owners: [...new Set(t.tasks.map((k) => k.owner))],
      tables: [...new Set(t.customizing.map((c) => c.table.toUpperCase()))],
      objects,
      tests: [],
    };
  });
}

/** The role each stage asks for: an approval counts as that role, whoever gave it. */
const stageRole = (specs: StageSpec[], stageId: string) => {
  const s = specs.find((x) => x.id === stageId);
  return s && "role" in s ? s.role : undefined;
};

export function approvalOf(
  row: {
    stageId: string;
    role: string;
    decision: string;
    actorId: string;
    actorName: string | null;
    createdAt: Date;
    assertion: unknown;
    evidence: unknown;
  },
  specs: StageSpec[],
  demo: boolean,
): PolicyApproval {
  const a = row.assertion as StoredAssertion | null;
  return {
    stage: row.stageId,
    role: stageRole(specs, row.stageId) ?? row.role,
    decision: row.decision === "reject" ? "reject" : "approve",
    by: personOf({ type: demo ? "demo" : "user", id: row.actorId, name: row.actorName, role: row.role }),
    at: iso(row.createdAt),
    signed: a
      ? {
          verified: a.verified === true,
          manifest_hash: a.manifestHash ?? "",
          ...(a.credential ? { credential: a.credential } : {}),
        }
      : null,
    evidence: (row.evidence as PolicyEvidence | null) ?? null,
  };
}

export interface InputRequest {
  workspaceId: string;
  releaseId: string;
  idx: LandscapeIndex;
  now: Date;
  point: PolicyPoint;
  /** Who acts; at a deploy, the release's creator. */
  actor?: PolicyPerson | undefined;
  approval?: PolicyApproval | undefined;
  override?: PolicyInput["override"];
  /** The system deployed to (or whose stage is overridden). */
  system?: string | undefined;
  demo?: boolean | undefined;
  /**
   * Clean-core levels of a transport's objects as it ships to `system` (P10); at deploy only. The
   * system's code must be loaded.
   */
  cleanCore?: ((ref: string, system: string) => Map<string, PolicyCleanCore> | undefined) | undefined;
}

export async function buildInput(tx: Tx, q: InputRequest): Promise<PolicyInput> {
  const [r] = await tx.select().from(releases).where(eq(releases.id, q.releaseId)).limit(1);
  if (!r) throw new ServiceError(404, "no such release", "not_found");
  const demo = q.demo ?? (await isDemoWorkspace(tx, q.workspaceId));
  const specs = r.stages as StageSpec[];
  const rows = await tx
    .select()
    .from(releaseItems)
    .where(eq(releaseItems.releaseId, q.releaseId))
    .orderBy(asc(releaseItems.position));
  const counted = await tx
    .select()
    .from(approvals)
    .where(and(eq(approvals.releaseId, q.releaseId), eq(approvals.counted, true)))
    .orderBy(asc(approvals.createdAt));
  const creator = personOf({
    type: r.via === "autopilot" ? "system" : demo ? "demo" : "user",
    id: r.createdBy,
    name: r.createdByName,
  });
  const input: PolicyInput = {
    point: q.point,
    now: iso(q.now),
    actor: q.actor ?? creator,
    release: {
      id: r.id,
      name: r.name,
      kind: r.kind === "urgent" ? "urgent" : "normal",
      manifest_hash: r.manifestHash ?? "",
      created_by: creator,
      stages: specs.map((s) => ({
        id: s.id,
        kind: s.kind,
        ...("role" in s ? { role: s.role } : {}),
        ...("system" in s ? { system: s.system } : "target" in s ? { system: s.target } : {}),
      })),
    },
    items: itemsOf(
      q.idx,
      rows,
      q.cleanCore && q.system && q.point === "deploy"
        ? (ref) => q.cleanCore?.(ref, q.system as string)
        : undefined,
    ),
    approvals: counted.map((a) => approvalOf(a, specs, demo)),
    landscape: landscapeOf(q.idx),
  };
  if (rows.length) {
    const links = await tx
      .select()
      .from(schema.ticketLinks)
      .where(
        and(
          eq(schema.ticketLinks.workspaceId, q.workspaceId),
          inArray(
            schema.ticketLinks.ref,
            rows.map((r) => r.ref),
          ),
        ),
      );
    for (const item of input.items) {
      const link = links.find((l) => l.ref === item.ref);
      if (link) item.ticket = link.ticket;
    }
  }
  const tests = (r.manifest as Manifest | null)?.tests ?? [];
  for (const item of input.items)
    item.tests = tests.filter((t) => t.ref === item.ref).map(({ id, kind }) => ({ id, kind }));
  if (q.approval) input.approval = q.approval;
  if (q.override) input.override = q.override;
  if (q.system) {
    const cal = await calendarOf(tx, q.workspaceId, q.now.getTime());
    const f = freezeAt(cal, q.system, q.now.getTime());
    input.deploy = {
      system: q.system,
      production: q.idx.systems.get(q.system)?.role === "PRD",
      ...(f ? { freeze: { reason: f.reason, until: new Date(f.until).toISOString() } } : {}),
    };
  }
  return input;
}
