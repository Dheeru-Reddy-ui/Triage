/**
 * Where a release deploys (plan P8): the simulator until a workspace connects its systems through the
 * Bridge (P12). Each workspace has its own copy of the sample landscape: its deploys are rows here,
 * replayed on top of the shared landscape, so one workspace's release never touches another's.
 *
 * Every deploy and undo is keyed by the workflow's idempotency key and recorded in the same
 * transaction as its effect: a retry after a crash finds the row and changes nothing.
 */
import { type LandscapeIndex, type Simulation, simulateImportsAsync } from "@triage/core";
import { schema, type Tx } from "@triage/db";
import type { DeployResult, ItemKind, ReleaseItem, VerifyResult } from "@triage/workflows/release";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { restoreBackup, takeBackup } from "../integration/backups";
import { readParameterValues, withParameters } from "../integration/index";

const { deployments, rollbacks } = schema;

export interface ArtifactVersion {
  version: string;
  /** False: the deploy itself fails (with `note`). */
  deploys?: boolean | undefined;
  /** False: it deploys, then fails the post-deploy check (with `note`). */
  healthy?: boolean | undefined;
  note?: string | undefined;
}

export interface Artifact {
  kind: Exclude<ItemKind, "transport">;
  ref: string;
  title: string;
  /** Version running in each system before any release of this workspace. */
  baseline: Record<string, string>;
  versions: ArtifactVersion[];
}

/** Kestrel Retail's integration and side-by-side apps, next to its ABAP transports. */
export const SAMPLE_ARTIFACTS: Artifact[] = [
  {
    kind: "cpi_package",
    ref: "com.kestrel.orders",
    title: "Order replication iFlows (Cloud Integration)",
    baseline: { K4Q: "1.4.1", K4P: "1.4.1" },
    versions: [
      { version: "1.4.1" },
      { version: "1.4.2" },
      {
        version: "1.5.0",
        healthy: false,
        note: "iFlow OrderReplicate fails its health check: the S/4HANA OData service answers 500",
      },
    ],
  },
  {
    kind: "cpi_package",
    ref: "com.kestrel.pricing",
    title: "Price list sync (Cloud Integration)",
    baseline: { K4Q: "2.0.3", K4P: "2.0.3" },
    versions: [{ version: "2.0.3" }, { version: "2.1.0" }],
  },
  {
    kind: "mta_archive",
    ref: "kestrel.pricing",
    title: "Pricing service (CAP on BTP)",
    baseline: { K4Q: "1.4.0", K4P: "1.4.0" },
    versions: [{ version: "1.4.0" }, { version: "1.5.0" }],
  },
  {
    kind: "mta_archive",
    ref: "kestrel-portal",
    title: "Store portal (CAP and Fiori on BTP)",
    baseline: { K4Q: "2.2.0", K4P: "2.2.0" },
    versions: [
      { version: "2.2.0" },
      { version: "2.3.0" },
      {
        version: "2.4.0-beta",
        deploys: false,
        note: "cf deploy fails: service binding kestrel-hana-hdi is missing",
      },
    ],
  },
];

export const artifactOf = (kind: ItemKind, ref: string) =>
  SAMPLE_ARTIFACTS.find((a) => a.kind === kind && a.ref === ref);

export interface DeployContext {
  tx: Tx;
  workspaceId: string;
  releaseId: string;
  item: ReleaseItem & { rowId: string };
  system: string;
  key: string;
  /** Engine time. */
  at: number;
  landscape: LandscapeIndex;
}

/** A deploy already made under this key: what it returned the first time. */
export async function deployedUnder(
  c: Pick<DeployContext, "tx" | "workspaceId" | "key">,
): Promise<DeployResult | undefined> {
  const [row] = await c.tx
    .select()
    .from(deployments)
    .where(and(eq(deployments.workspaceId, c.workspaceId), eq(deployments.idempotencyKey, c.key)))
    .limit(1);
  if (!row) return undefined;
  return { ok: row.status !== "failed", rc: row.rc ?? 0, deploymentId: row.id, message: row.message ?? "" };
}

async function record(
  c: DeployContext,
  r: { ok: boolean; rc: number; message: string; restore: unknown; version?: string | null | undefined },
): Promise<DeployResult> {
  const [row] = await c.tx
    .insert(deployments)
    .values({
      workspaceId: c.workspaceId,
      releaseId: c.releaseId,
      itemId: c.item.rowId,
      system: c.system,
      idempotencyKey: c.key,
      kind: c.item.kind,
      ref: c.item.ref,
      version: r.version ?? c.item.version ?? null,
      status: r.ok ? "deployed" : "failed",
      rc: r.rc,
      message: r.message,
      restore: r.restore,
      deployedAt: new Date(c.at),
    })
    .returning({ id: deployments.id });
  return { ok: r.ok, rc: r.rc, deploymentId: row?.id ?? "", message: r.message };
}

/**
 * This workspace's transports deployed to `system`, oldest first: what the simulator applies before
 * anything it reviews there.
 */
export async function deployedTransports(tx: Tx, workspaceId: string, system: string): Promise<string[]> {
  const rows = await tx
    .select({ ref: deployments.ref })
    .from(deployments)
    .where(
      and(
        eq(deployments.workspaceId, workspaceId),
        eq(deployments.system, system),
        eq(deployments.kind, "transport"),
        eq(deployments.status, "deployed"),
      ),
    )
    .orderBy(asc(deployments.deployedAt), asc(deployments.createdAt));
  return rows.map((r) => r.ref);
}

/** A transport's import simulated on top of what the workspace deployed to the system before it. */
export interface TransportImport {
  before: string[];
  result: SimulatedImport;
}

type SimulatedImport = Simulation["systems"][number]["imports"][number];

/**
 * Simulates a transport's import. On real code a review takes seconds, so the deploy activity runs it
 * before its transaction (PGlite runs one at a time) and `deployTransport` records it.
 */
export async function simulateTransport(
  landscape: LandscapeIndex,
  ref: string,
  system: string,
  before: string[],
): Promise<TransportImport> {
  const sim = await simulateImportsAsync(
    landscape.landscape,
    { steps: [[ref]], systems: [system], applied: { [system]: before } },
    { duty: 0.5 },
  );
  const result = sim.systems[0]?.imports.at(-1);
  if (!result) throw new Error(`the simulator returned nothing for ${ref}`);
  return { before, result };
}

/**
 * Records a transport's import. `simulated` is used when the system's deploys haven't changed since it
 * was made; otherwise the import is simulated again here.
 */
export async function deployTransport(c: DeployContext, simulated?: TransportImport): Promise<DeployResult> {
  const done = await deployedUnder(c);
  if (done) return done;
  const before = await deployedTransports(c.tx, c.workspaceId, c.system);
  const same =
    simulated !== undefined &&
    simulated.before.length === before.length &&
    simulated.before.every((r, i) => r === before[i]);
  const result = (same ? simulated : await simulateTransport(c.landscape, c.item.ref, c.system, before))
    .result;
  if (result.status === "already_imported")
    return record(c, { ok: true, rc: 0, message: `already in ${c.system}`, restore: null });
  const rc = result.rc ?? 12;
  const ok = result.status === "imported" && rc < 8;
  const why = result.blockers[0];
  return record(c, {
    ok,
    rc,
    message: ok
      ? `imported with RC ${rc}`
      : `RC ${rc}${why ? `: ${why.message}${why.object ? ` (${why.object}${why.line ? `:${why.line}` : ""})` : ""}` : ""}`,
    restore: result.restorePoint ?? null,
  });
}

/** The version of an artifact running in `system`: this workspace's last deploy, or the baseline. */
async function runningVersion(c: DeployContext, a: Artifact): Promise<string | undefined> {
  const [row] = await c.tx
    .select({ version: deployments.version })
    .from(deployments)
    .where(
      and(
        eq(deployments.workspaceId, c.workspaceId),
        eq(deployments.system, c.system),
        eq(deployments.kind, a.kind),
        eq(deployments.ref, a.ref),
        eq(deployments.status, "deployed"),
      ),
    )
    .orderBy(desc(deployments.deployedAt), desc(deployments.createdAt))
    .limit(1);
  return row?.version ?? a.baseline[c.system];
}

export async function deployArtifact(c: DeployContext): Promise<DeployResult> {
  const done = await deployedUnder(c);
  if (done) return done;
  const a = artifactOf(c.item.kind, c.item.ref);
  const v = a?.versions.find((x) => x.version === c.item.version);
  if (!a || !v)
    return record(c, {
      ok: false,
      rc: 12,
      message: `${c.item.ref} ${c.item.version ?? ""} is not in the catalog`,
      restore: null,
    });
  const previous = await runningVersion(c, a);
  if (v.deploys === false)
    return record(c, { ok: false, rc: 8, message: v.note ?? "the deploy failed", restore: { previous } });
  const what = c.item.kind === "cpi_package" ? "deployed to the tenant" : "deployed to the space";
  const deployed = await record(c, {
    ok: true,
    rc: 0,
    message: `${c.item.ref} ${v.version} ${what}`,
    restore: { previous },
  });
  // A copy of what it replaced, with the parameter values in effect: the rollback restores it (P11).
  if (previous !== undefined && previous !== v.version) {
    const values = await readParameterValues(c.tx, c.workspaceId);
    await takeBackup(c.tx, {
      workspaceId: c.workspaceId,
      system: c.system,
      kind: a.kind,
      ref: a.ref,
      version: previous,
      deploymentId: deployed.deploymentId,
      key: c.key,
      landscape: withParameters(c.landscape.landscape, values),
    });
  }
  return deployed;
}

/**
 * Undoes one deploy: back to the object versions (ABAP) or the version (CPI, MTA) it replaced, restored
 * from the backup the deploy took. A backup that fails its hash check is not restored.
 */
export async function undeploy(c: {
  tx: Tx;
  workspaceId: string;
  releaseId: string;
  deploymentId: string;
  key: string;
  at: number;
}): Promise<{ ok: boolean; restored: unknown; again: boolean }> {
  const [done] = await c.tx
    .select()
    .from(rollbacks)
    .where(and(eq(rollbacks.workspaceId, c.workspaceId), eq(rollbacks.idempotencyKey, c.key)))
    .limit(1);
  if (done)
    return {
      ok: true,
      restored: (done.result as { restored?: unknown } | null)?.restored ?? null,
      again: true,
    };
  const [d] = await c.tx.select().from(deployments).where(eq(deployments.id, c.deploymentId)).limit(1);
  if (!d) throw new Error(`no deployment ${c.deploymentId}`);
  // A CPI package or MTA goes back to the copy its deploy took, if its hash still holds (P11).
  const backup = d.kind === "transport" ? undefined : await restoreBackup(c.tx, c.workspaceId, d.id);
  if (backup?.intact === false) return { ok: false, restored: backup, again: false };
  const restored =
    d.kind === "transport"
      ? ((d.restore as { objects?: unknown } | null)?.objects ?? [])
      : { version: (d.restore as { previous?: string } | null)?.previous ?? null, ...backup };
  await c.tx
    .update(deployments)
    .set({ status: "rolled_back", rolledBackAt: new Date(c.at) })
    .where(eq(deployments.id, d.id));
  await c.tx.insert(rollbacks).values({
    workspaceId: c.workspaceId,
    releaseId: c.releaseId,
    deploymentId: d.id,
    idempotencyKey: c.key,
    result: { restored },
    at: new Date(c.at),
  });
  return { ok: true, restored, again: false };
}

/** Post-deploy checks: every deploy is in place, and each app answers its health check. */
export async function verify(c: {
  tx: Tx;
  workspaceId: string;
  deploymentIds: string[];
}): Promise<VerifyResult> {
  if (c.deploymentIds.length === 0) return { ok: true, problems: [] };
  const rows = await c.tx.select().from(deployments).where(inArray(deployments.id, c.deploymentIds));
  const problems: string[] = [];
  for (const d of rows) {
    if (d.status !== "deployed") problems.push(`${d.ref} is ${d.status.replace("_", " ")} in ${d.system}`);
    if (d.kind === "transport" && (d.rc ?? 0) >= 8) problems.push(`${d.ref} imported with RC ${d.rc}`);
    if (d.kind !== "transport") {
      const v = artifactOf(d.kind as ItemKind, d.ref)?.versions.find((x) => x.version === d.version);
      if (v?.healthy === false) problems.push(`${d.ref} ${d.version}: ${v.note ?? "health check failed"}`);
    }
  }
  if (rows.length !== c.deploymentIds.length) problems.push("a deployment the release made is missing");
  return { ok: problems.length === 0, problems };
}
