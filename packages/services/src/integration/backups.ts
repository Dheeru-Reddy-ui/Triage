/**
 * Artifact versions kept for backup and rollback (plan P11, M6). Before a deploy replaces what a
 * stage runs, the running version is copied: the iFlow models, or the MTA descriptor with its files,
 * plus the parameter values in effect. The copy is hashed and never rewritten. A rollback restores
 * that copy, not whatever the catalog now calls the same version number. If the copy no longer
 * matches its hash, the rollback refuses to restore it.
 */
import { createHash } from "node:crypto";
import {
  artifactOfChange,
  diffIflow,
  type IflowChange,
  type IntegrationArtifactKind,
  iflowOf,
  type Landscape,
  type MtaModel,
  type ObjectVersion,
} from "@triage/core";
import { type Db, schema, type Tx, withWorkspace } from "@triage/db";
import { and, asc, desc, eq } from "drizzle-orm";
import { canonicalJson } from "../releases/manifest";

const { artifactBackups, deployments } = schema;

export interface ArtifactContent {
  kind: IntegrationArtifactKind;
  ref: string;
  version: string;
  /** What the version is made of, by object key: `{ iflow }`, or `{ mta, files }`. Empty when unmodeled. */
  objects: Record<string, Record<string, unknown>>;
  /** The parameter values in effect on the stage, by iFlow. */
  parameters: Record<string, Record<string, string>>;
}

export const contentHash = (c: ArtifactContent) =>
  createHash("sha256").update(canonicalJson(c)).digest("hex");

function label(key: string, ver: ObjectVersion): string | undefined {
  if (key.startsWith("IFLW:")) return iflowOf(ver)?.version;
  if (key.startsWith("MTAR:")) return (ver.meta?.mta as MtaModel | undefined)?.version;
  return undefined;
}

/** The object versions a CPI package or MTA version is made of: what the changes shipping it carry. */
export function artifactObjects(
  L: Pick<Landscape, "objects" | "transports">,
  kind: IntegrationArtifactKind,
  ref: string,
  version: string,
): Array<{ key: string; ver: ObjectVersion }> {
  const keys = new Set<string>();
  for (const cs of L.transports) {
    const a = artifactOfChange(L, cs);
    if (a?.kind === kind && a.ref === ref) for (const i of cs.items) keys.add(i.key);
  }
  const out: Array<{ key: string; ver: ObjectVersion }> = [];
  for (const key of [...keys].sort()) {
    const ver = L.objects.find((o) => o.key === key)?.versions.find((v) => label(key, v) === version);
    if (ver) out.push({ key, ver });
  }
  return out;
}

/** A version's content on a stage: its models and the stage's parameter values for its iFlows. */
export function artifactContent(
  L: Landscape,
  kind: IntegrationArtifactKind,
  ref: string,
  version: string,
  system?: string,
): ArtifactContent {
  const objects: ArtifactContent["objects"] = {};
  const parameters: ArtifactContent["parameters"] = {};
  for (const { key, ver } of artifactObjects(L, kind, ref, version)) {
    if (key.startsWith("IFLW:")) {
      objects[key] = { iflow: ver.meta?.iflow };
      const id = key.slice(5);
      const values = system ? L.state[system]?.integration?.parameters?.[id] : undefined;
      if (values) parameters[id] = { ...values };
    } else if (key.startsWith("MTAR:")) objects[key] = { mta: ver.meta?.mta, files: ver.meta?.files ?? {} };
  }
  return { kind, ref, version, objects, parameters };
}

export interface BackupRecord {
  id: string;
  kind: IntegrationArtifactKind;
  ref: string;
  version: string;
  system: string;
  hash: string;
  deploymentId: string;
  createdAt: string;
  /** Object keys the copy holds. */
  objects: string[];
}

/**
 * Copies what `system` runs before a deploy replaces it, in the deploy's own transaction. `L` holds
 * the workspace's parameter values (`withParameters`).
 */
export async function takeBackup(
  tx: Tx,
  c: {
    workspaceId: string;
    system: string;
    kind: IntegrationArtifactKind;
    ref: string;
    version: string;
    deploymentId: string;
    key: string;
    landscape: Landscape;
  },
): Promise<{ id: string; hash: string }> {
  const content = artifactContent(c.landscape, c.kind, c.ref, c.version, c.system);
  const hash = contentHash(content);
  const [row] = await tx
    .insert(artifactBackups)
    .values({
      workspaceId: c.workspaceId,
      kind: c.kind,
      ref: c.ref,
      version: c.version,
      system: c.system,
      hash,
      content,
      deploymentId: c.deploymentId,
      idempotencyKey: c.key,
    })
    .onConflictDoNothing({ target: [artifactBackups.workspaceId, artifactBackups.idempotencyKey] })
    .returning({ id: artifactBackups.id });
  if (row) return { id: row.id, hash };
  const [had] = await tx
    .select({ id: artifactBackups.id, hash: artifactBackups.hash })
    .from(artifactBackups)
    .where(and(eq(artifactBackups.workspaceId, c.workspaceId), eq(artifactBackups.idempotencyKey, c.key)))
    .limit(1);
  if (!had) throw new Error(`the backup under ${c.key} is missing`);
  return had;
}

export interface Restored {
  version: string | null;
  backup?: string | undefined;
  hash?: string | undefined;
  /** The copy still matches the hash it was taken with. */
  intact?: boolean | undefined;
}

/** What a rollback of a deploy restores: the backup it took, checked against its hash. */
export async function restoreBackup(
  tx: Tx,
  workspaceId: string,
  deploymentId: string,
): Promise<Restored | undefined> {
  const [b] = await tx
    .select()
    .from(artifactBackups)
    .where(and(eq(artifactBackups.workspaceId, workspaceId), eq(artifactBackups.deploymentId, deploymentId)))
    .limit(1);
  if (!b) return undefined;
  const intact = contentHash(b.content as ArtifactContent) === b.hash;
  return { version: b.version, backup: b.id, hash: b.hash, intact };
}

export interface ArtifactDeploy {
  id: string;
  releaseId: string;
  system: string;
  version: string | null;
  status: string;
  message: string | null;
  deployedAt: string;
  rolledBackAt: string | null;
  /** The copy taken of what the deploy replaced. */
  backup?: BackupRecord | undefined;
}

/** A CPI package's or MTA's deploys in this workspace, newest first, each with the backup it took. */
export async function artifactHistory(
  db: Db,
  workspaceId: string,
  kind: IntegrationArtifactKind,
  ref: string,
): Promise<ArtifactDeploy[]> {
  return withWorkspace(db, workspaceId, async (tx) => {
    const deploys = await tx
      .select()
      .from(deployments)
      .where(
        and(eq(deployments.workspaceId, workspaceId), eq(deployments.kind, kind), eq(deployments.ref, ref)),
      )
      .orderBy(desc(deployments.deployedAt), desc(deployments.createdAt));
    const backups = await tx
      .select()
      .from(artifactBackups)
      .where(
        and(
          eq(artifactBackups.workspaceId, workspaceId),
          eq(artifactBackups.kind, kind),
          eq(artifactBackups.ref, ref),
        ),
      )
      .orderBy(asc(artifactBackups.createdAt));
    const byDeploy = new Map(backups.map((b) => [b.deploymentId, b]));
    return deploys.map((d) => {
      const b = byDeploy.get(d.id);
      return {
        id: d.id,
        releaseId: d.releaseId,
        system: d.system,
        version: d.version,
        status: d.status,
        message: d.message,
        deployedAt: d.deployedAt.toISOString(),
        rolledBackAt: d.rolledBackAt?.toISOString() ?? null,
        backup: b
          ? {
              id: b.id,
              kind: b.kind as IntegrationArtifactKind,
              ref: b.ref,
              version: b.version,
              system: b.system,
              hash: b.hash,
              deploymentId: b.deploymentId,
              createdAt: b.createdAt.toISOString(),
              objects: Object.keys((b.content as ArtifactContent).objects ?? {}),
            }
          : undefined,
      };
    });
  });
}

/** The semantic diff of two versions of an iFlow package, iFlow by iFlow. */
export function packageDiff(
  L: Landscape,
  ref: string,
  from: string,
  to: string,
): Array<{ key: string; changes: IflowChange[] }> {
  const before = new Map(artifactObjects(L, "cpi_package", ref, from).map((x) => [x.key, x.ver]));
  return artifactObjects(L, "cpi_package", ref, to).flatMap(({ key, ver }) => {
    const a = iflowOf(before.get(key));
    const b = iflowOf(ver);
    return a && b ? [{ key, changes: diffIflow(a, b) }] : [];
  });
}
