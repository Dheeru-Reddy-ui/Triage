import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangeSet, Landscape, RepoObject, SystemState } from "@triage/core";
import { type CrCatalog, type CrIndex, indexCatalog } from "./cr/cloudification";
import { hydrate, reviewVersions } from "./replay/hydrate";
import { mergeInto } from "./replay/landscape";
import { cloneDir, loadSources, repoRoot } from "./sources";

/**
 * The Kestrel landscape on real code: the replayed open-source history (data/catalog/abap.json)
 * merged into a base landscape, usually the Kestrel fixture. Versions name blobs; `prepareReview`
 * loads the ones a review against a system can read.
 */

export interface AbapCatalog {
  format: 1;
  repos: Array<{
    repo: string;
    head: string;
    releases: Array<{ name: string; commit: string; date: string }>;
  }>;
  objects: RepoObject[];
  transports: ChangeSet[];
  state: Record<string, SystemState>;
  collisions: string[];
}

export function loadAbapCatalog(root = repoRoot()): AbapCatalog {
  const file = join(root, "data", "catalog", "abap.json");
  if (!existsSync(file)) throw new Error(`${file} is missing: run pnpm ingest fetch && pnpm ingest build`);
  const cat = JSON.parse(readFileSync(file, "utf8")) as AbapCatalog;
  if (cat.format !== 1) throw new Error(`${file}: unknown format`);
  return cat;
}

/**
 * SAP's Cloudification Repository as `pnpm ingest build` wrote it (data/catalog/cloudification.json),
 * indexed for the clean-core advisor; undefined when it hasn't been built.
 */
export function loadCleanCoreCatalog(root = repoRoot()): CrIndex | undefined {
  const file = join(root, "data", "catalog", "cloudification.json");
  if (!existsSync(file)) return undefined;
  const cat = JSON.parse(readFileSync(file, "utf8")) as CrCatalog;
  if (cat.format !== 1) throw new Error(`${file}: unknown format`);
  return indexCatalog(cat);
}

export interface RealLandscape {
  landscape: Landscape;
  /** Clone of each replayed repository, for loading versions. */
  repos: Record<string, string>;
  catalog: AbapCatalog;
}

/** Merges the replayed history into a copy of `base`. */
export function realLandscape(base: Landscape, root = repoRoot()): RealLandscape {
  const catalog = loadAbapCatalog(root);
  const copy = structuredClone(catalog);
  const landscape = mergeInto(structuredClone(base), {
    objects: copy.objects,
    transports: copy.transports,
    state: copy.state,
    collisions: copy.collisions,
    transportOf: new Map(),
  });
  const repos: Record<string, string> = {};
  for (const s of loadSources(join(root, "data", "sources.json")).sources)
    if (s.kind === "abapgit") repos[s.id] = cloneDir(s, root);
  return { landscape, repos, catalog };
}

/** Loads what a review against `target` can read. Returns how many versions were loaded. */
export function prepareReview(real: RealLandscape, target: string): Promise<number> {
  return hydrate(real.landscape, real.repos, reviewVersions(real.landscape, target));
}
