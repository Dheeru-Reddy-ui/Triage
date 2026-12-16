import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CdsModel, parseCds } from "./btp/cds";
import { type EdmxModel, parseEdmx } from "./btp/edmx";
import { type MtaModel, parseMta } from "./btp/mta";
import { type IflowModel, parseArchive, type ValueMappingModel } from "./cpi/iflow";
import { type CrCatalog, parseCrFile } from "./cr/cloudification";
import { gitText, readBlobs, text } from "./git/git";
import { buildLandscape, type ReplayedLandscape } from "./replay/landscape";
import { type RepoHistory, replayRepo } from "./replay/replay";
import type { AbapGitSource, CapSource, CpiSource, CrSource } from "./sources";

/** Builds the catalog from local clones at the pinned commits. Offline: missing blobs are errors. */

export interface TreeFile {
  path: string;
  id: string;
}

export async function treeAt(dir: string, commit: string): Promise<TreeFile[]> {
  return (await gitText(dir, ["ls-tree", "-r", "--format=%(objectname) %(path)", commit]))
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => ({ id: l.slice(0, 40), path: l.slice(41) }));
}

/** Sizes of the blobs present locally; absent ones are left out. */
export async function presentSizes(dir: string, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const out = await gitText(dir, ["cat-file", "--batch-check=%(objectname) %(objectsize)"], {
    input: `${ids.join("\n")}\n`,
  });
  const sizes = new Map<string, number>();
  for (const line of out.split("\n")) {
    const [id, size] = line.split(" ");
    if (id && size && size !== "missing") sizes.set(id, Number(size));
  }
  return sizes;
}

async function readFiles(dir: string, files: TreeFile[]): Promise<Map<string, Buffer>> {
  const blobs = await readBlobs(
    dir,
    files.map((f) => f.id),
  );
  const out = new Map<string, Buffer>();
  for (const f of files) {
    const b = blobs.get(f.id);
    if (!b) throw new Error(`${f.path} (${f.id}) is not in the local store: run the fetch step`);
    out.set(f.path, b);
  }
  return out;
}

export interface AbapPart {
  histories: RepoHistory[];
  landscape: ReplayedLandscape;
}

export async function buildAbap(sources: Array<{ source: AbapGitSource; dir: string }>): Promise<AbapPart> {
  const histories: RepoHistory[] = [];
  for (const { source, dir } of sources)
    histories.push(
      await replayRepo(dir, { repo: source.id, rootPackage: source.rootPackage, ref: source.commit }),
    );
  return { histories, landscape: buildLandscape(histories) };
}

export interface CpiPart {
  source: string;
  commit: string;
  archives: number;
  /** Archives under the prefix that are not in the local store (over the size cap when fetched). */
  notFetched: number;
  iflows: Array<IflowModel & { archive: string }>;
  valueMappings: Array<ValueMappingModel & { archive: string }>;
  skipped: Array<{ path: string; reason: string }>;
}

export async function buildCpi(source: CpiSource, dir: string): Promise<CpiPart> {
  const zips = (await treeAt(dir, source.commit)).filter(
    (f) => f.path.startsWith(source.prefix) && f.path.toLowerCase().endsWith(".zip"),
  );
  const sizes = await presentSizes(
    dir,
    zips.map((z) => z.id),
  );
  const take = zips.filter((z) => (sizes.get(z.id) ?? Number.POSITIVE_INFINITY) <= source.maxZipBytes);
  const data = await readFiles(dir, take);
  const part: CpiPart = {
    source: source.id,
    commit: source.commit,
    archives: take.length,
    notFetched: zips.filter((z) => !sizes.has(z.id)).length,
    iflows: [],
    valueMappings: [],
    skipped: [],
  };
  for (const z of take) {
    const r = parseArchive(data.get(z.path) as Buffer, z.path);
    for (const m of r.iflows) part.iflows.push({ ...m, archive: z.path });
    for (const m of r.valueMappings) part.valueMappings.push({ ...m, archive: z.path });
    part.skipped.push(...r.skipped);
  }
  return part;
}

export interface BtpPart {
  source: string;
  commit: string;
  mta: Array<{ path: string; model: MtaModel }>;
  cds: Array<{ path: string; model: CdsModel }>;
  edmx: Array<{ path: string; model: EdmxModel }>;
  errors: Array<{ path: string; message: string }>;
}

export async function buildCap(source: CapSource, dir: string): Promise<BtpPart> {
  const files = (await treeAt(dir, source.commit)).filter(
    (f) =>
      (source.prefix === undefined || f.path.startsWith(source.prefix)) &&
      (/(^|\/)mta\.yaml$/.test(f.path) || f.path.endsWith(".cds") || f.path.endsWith(".edmx")),
  );
  const data = await readFiles(dir, files);
  const part: BtpPart = { source: source.id, commit: source.commit, mta: [], cds: [], edmx: [], errors: [] };
  for (const f of files) {
    const content = text(data.get(f.path) as Buffer);
    try {
      if (f.path.endsWith("mta.yaml")) part.mta.push({ path: f.path, model: parseMta(content) });
      else if (f.path.endsWith(".cds")) part.cds.push({ path: f.path, model: parseCds(content) });
      else part.edmx.push({ path: f.path, model: parseEdmx(content) });
    } catch (e) {
      part.errors.push({ path: f.path, message: (e as Error).message });
    }
  }
  return part;
}

export async function buildCr(source: CrSource, dir: string): Promise<CrCatalog> {
  const files = (await treeAt(dir, source.commit)).filter(
    (f) => f.path === source.releaseInfo || f.path === source.classifications,
  );
  if (files.length !== 2)
    throw new Error(`${source.id}: ${source.releaseInfo} or ${source.classifications} not found`);
  const data = await readFiles(dir, files);
  return {
    format: 1,
    commit: source.commit,
    files: [source.releaseInfo, source.classifications],
    entries: [
      ...parseCrFile(text(data.get(source.releaseInfo) as Buffer), "releaseInfo"),
      ...parseCrFile(text(data.get(source.classifications) as Buffer), "classifications"),
    ],
  };
}

/** Writes a catalog file and returns the SHA-256 of what was written. */
export function writeJson(dir: string, name: string, value: unknown): string {
  mkdirSync(dir, { recursive: true });
  const body = `${JSON.stringify(value)}\n`;
  writeFileSync(join(dir, name), body);
  return createHash("sha256").update(body).digest("hex");
}

/** The serializable part of an ABAP build. */
export function abapCatalog(part: AbapPart) {
  return {
    format: 1 as const,
    repos: part.histories.map((h) => ({
      repo: h.repo,
      head: h.head,
      layout: h.layout,
      releases: h.releases,
      stats: h.stats,
    })),
    objects: part.landscape.objects,
    transports: part.landscape.transports,
    state: part.landscape.state,
    collisions: part.landscape.collisions,
  };
}
