import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { git, gitText } from "./git/git";

/**
 * The public sources TRiage imports, pinned to commits in `data/sources.json`. Fetching is the only
 * step that uses the network; building the catalog reads the local object stores at the pinned
 * commits and nothing else.
 */

interface SourceBase {
  id: string;
  url: string;
  commit: string;
  license: string;
  copyright: string;
}

export interface AbapGitSource extends SourceBase {
  kind: "abapgit";
  /** Package of the starting folder: transportable, so in the customer namespace. */
  rootPackage: string;
}

export interface CpiSource extends SourceBase {
  kind: "cpi";
  /** Path prefix of the archives to read. */
  prefix: string;
  /** Archives larger than this are left out. */
  maxZipBytes: number;
}

export interface CapSource extends SourceBase {
  kind: "cap";
  /** Path prefix to read below. Default: the whole repository. */
  prefix?: string | undefined;
}

export interface CrSource extends SourceBase {
  kind: "cloudification";
  /** Release info (on-premise / private cloud) and classification files to read. */
  releaseInfo: string;
  classifications: string;
}

export type Source = AbapGitSource | CpiSource | CapSource | CrSource;

export interface SourcesFile {
  format: 1;
  sources: Source[];
}

/** Repository root: the folder with pnpm-workspace.yaml above this package. */
export function repoRoot(from = dirname(fileURLToPath(import.meta.url))): string {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error("repository root not found");
    dir = up;
  }
}

export function loadSources(file = join(repoRoot(), "data", "sources.json")): SourcesFile {
  const doc = JSON.parse(readFileSync(file, "utf8")) as SourcesFile;
  if (doc.format !== 1 || !Array.isArray(doc.sources)) throw new Error(`${file}: unknown format`);
  const ids = new Set<string>();
  for (const s of doc.sources) {
    if (!/^[a-z0-9-]+$/.test(s.id) || ids.has(s.id)) throw new Error(`${file}: bad or repeated id ${s.id}`);
    if (!/^[0-9a-f]{40}$/.test(s.commit)) throw new Error(`${file}: ${s.id} is not pinned to a commit`);
    if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(s.url))
      throw new Error(`${file}: ${s.id} url must be a GitHub repository`);
    ids.add(s.id);
  }
  return doc;
}

export function cloneDir(source: Source, root = repoRoot()): string {
  return join(root, "data", "repos", source.id);
}

/** Files every source keeps for attribution. */
const LEGAL = /^(LICENSE|LICENSE\.\w+|NOTICE|NOTICE\.\w+|REUSE\.toml|LICENSES\/.+)$/;

/**
 * Blob sizes of a GitHub repository at a commit, from the GitHub API: a blob-less clone cannot size a
 * blob without downloading it.
 */
export async function githubBlobSizes(url: string, commit: string): Promise<Map<string, number>> {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)$/.exec(url);
  if (!m) throw new Error(`not a GitHub repository: ${url}`);
  const res = await fetch(`https://api.github.com/repos/${m[1]}/${m[2]}/git/trees/${commit}?recursive=1`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "triage-ingest" },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status} listing ${url}`);
  const body = (await res.json()) as {
    truncated?: boolean;
    tree: Array<{ path: string; type: string; size?: number }>;
  };
  if (body.truncated) throw new Error(`GitHub truncated the tree of ${url}`);
  return new Map(body.tree.filter((t) => t.type === "blob").map((t) => [t.path, t.size ?? 0]));
}

/**
 * Paths a source needs at its pinned commit (abapGit sources need their whole history instead).
 * `sizes` lets the fetch step leave out archives over the size cap; the build step passes the sizes
 * of the blobs it has.
 */
export async function wantedPaths(
  source: Source,
  dir: string,
  sizes?: Map<string, number>,
): Promise<string[]> {
  const list = (await gitText(dir, ["ls-tree", "-r", "--format=%(path)", source.commit]))
    .split("\n")
    .filter((p) => p !== "");
  switch (source.kind) {
    case "abapgit":
      return list;
    case "cpi":
      return list.filter(
        (p) =>
          LEGAL.test(p) ||
          (p.startsWith(source.prefix) &&
            p.toLowerCase().endsWith(".zip") &&
            (sizes === undefined || (sizes.get(p) ?? Number.POSITIVE_INFINITY) <= source.maxZipBytes)),
      );
    case "cap":
      return list.filter(
        (p) =>
          LEGAL.test(p) ||
          ((source.prefix === undefined || p.startsWith(source.prefix)) &&
            (/(^|\/)mta\.yaml$/.test(p) || p.endsWith(".cds") || p.endsWith(".edmx"))),
      );
    case "cloudification":
      return list.filter((p) => LEGAL.test(p) || p === source.releaseInfo || p === source.classifications);
  }
}

/**
 * Makes the pinned commit and the blobs a source needs available locally. ABAP sources are full
 * clones (the replay reads every commit); the others are shallow, blob-less clones that fetch only
 * the blobs they need, without a working tree (some sample paths are not valid on Windows).
 */
export async function fetchSource(
  source: Source,
  dir: string,
  log: (m: string) => void = () => {},
): Promise<void> {
  const parent = dirname(dir);
  mkdirSync(parent, { recursive: true });
  const net = { network: true };
  if (!existsSync(join(dir, ".git"))) {
    log(`clone ${source.url}`);
    const args =
      source.kind === "abapgit"
        ? ["clone", "--quiet", "--no-checkout", source.url, dir]
        : ["clone", "--quiet", "--depth", "1", "--filter=blob:none", "--no-checkout", source.url, dir];
    await git(parent, args, net);
  }
  const has = await git(dir, ["cat-file", "-e", `${source.commit}^{commit}`]).then(
    () => true,
    () => false,
  );
  if (!has) {
    log(`fetch ${source.commit.slice(0, 12)}`);
    const args =
      source.kind === "abapgit"
        ? ["fetch", "--quiet", "--tags", "origin"]
        : ["fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", source.commit];
    await git(dir, args, net);
  }
  if (source.kind === "abapgit") {
    // Tags are release points; make sure they are present.
    await git(dir, ["fetch", "--quiet", "--tags", "origin"], net).catch(() => undefined);
    return;
  }
  const sizes = source.kind === "cpi" ? await githubBlobSizes(source.url, source.commit) : undefined;
  const paths = new Set(await wantedPaths(source, dir, sizes));
  const ids = (await gitText(dir, ["ls-tree", "-r", "--format=%(objectname) %(path)", source.commit]))
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => [l.slice(0, 40), l.slice(41)] as const)
    .filter(([, p]) => paths.has(p))
    .map(([id]) => id);
  const check = await gitText(dir, ["cat-file", "--batch-check=%(objectname)"], {
    input: `${ids.join("\n")}\n`,
  });
  const missing = check
    .split("\n")
    .filter((l) => l.endsWith(" missing"))
    .map((l) => l.slice(0, 40));
  if (missing.length > 0) {
    log(`fetch ${missing.length} blobs`);
    // What git itself runs to fill a partial clone, for many objects at once.
    await git(
      dir,
      [
        "-c",
        "fetch.negotiationAlgorithm=noop",
        "fetch",
        "--quiet",
        "origin",
        "--no-tags",
        "--no-write-fetch-head",
        "--recurse-submodules=no",
        "--filter=blob:none",
        "--stdin",
      ],
      { input: `${missing.join("\n")}\n`, network: true },
    );
  }
}
