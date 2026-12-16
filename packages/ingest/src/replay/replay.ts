import type { ObjectAttrs } from "@triage/core";
import { parseMetadata } from "../abapgit/metadata";
import { type RepoLayout, readLayout } from "../abapgit/naming";
import { type FileOwner, ownerOfPath } from "../abapgit/objects";
import { gitText, readBlobs, text } from "../git/git";
import { mainline, mainlineCommits, tagsByDate } from "../git/log";

/**
 * Replays an abapGit repository's history. Each first-parent commit that changes objects becomes
 * one change (a merged pull request is one change: merges are diffed against their first parent).
 * Each object a commit changes gets a new version: the blob ids of its files after the commit. The
 * repository is the content store; versions only name blobs (see hydrate.ts).
 */

export interface VersionRecord {
  v: number;
  commit: string;
  /** File name → git blob id. Empty for a deletion. */
  blobs: Record<string, string>;
  deleted?: boolean | undefined;
  /** Attributes known while replaying: a function module's group and signature. */
  attrs?: ObjectAttrs | undefined;
}

export interface ObjectHistory {
  key: string;
  type: string;
  /** Package of the folder the object was last in. */
  package: string;
  versions: VersionRecord[];
}

export interface ReplayedItem {
  key: string;
  v: number;
  op: "modify" | "delete";
}

export interface ReplayedCommit {
  sha: string;
  author: string;
  authorDate: string;
  commitDate: string;
  message: string;
  /** Position on the first-parent line, 0 for its first commit. */
  position: number;
  items: ReplayedItem[];
}

export interface Release {
  name: string;
  commit: string;
  position: number;
  date: string;
  /** A point picked every `releaseEvery` changes because the repository has too few tags. */
  synthetic: boolean;
}

export interface RepoHistory {
  repo: string;
  head: string;
  layout: RepoLayout;
  objects: ObjectHistory[];
  commits: ReplayedCommit[];
  releases: Release[];
  stats: {
    mainlineCommits: number;
    commitsWithoutObjects: number;
    filesOutsideObjects: number;
    fileChanges: number;
  };
}

export interface ReplayOptions {
  /** Short id used in transports and the catalog. */
  repo: string;
  /** Package of the starting folder. */
  rootPackage: string;
  /** Commit to replay up to. Default HEAD. */
  ref?: string | undefined;
  /** Fewer tags than this on the first-parent line means synthetic release points. Default 3. */
  minTags?: number | undefined;
  /** Distance between synthetic release points, in changes. Default 15. */
  releaseEvery?: number | undefined;
}

const sameBlobs = (a: Record<string, string>, b: Record<string, string>): boolean => {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => a[k] === b[k]);
};

const sorted = (m: Map<string, string>): Record<string, string> =>
  Object.fromEntries([...m.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));

/** Signature of every function module a group's XML lists. */
function signatures(xml: string, group: string): Map<string, ObjectAttrs> {
  const out = new Map<string, ObjectAttrs>();
  for (const fm of parseMetadata("FUGR", xml).functions ?? []) {
    if (fm.name === "") continue;
    out.set(`FUNC:${fm.name.toUpperCase()}`, {
      group,
      rfc: fm.rfc,
      params: fm.params,
      description: fm.description,
    });
  }
  return out;
}

export async function replayRepo(dir: string, opts: ReplayOptions): Promise<RepoHistory> {
  const head = (await gitText(dir, ["rev-parse", opts.ref ?? "HEAD"])).trim();
  const dotAbapGit = await gitText(dir, ["show", `${head}:.abapgit.xml`]).catch(() => undefined);
  const layout = readLayout(dotAbapGit, opts.rootPackage);
  const line = (await mainline(dir, head)).reverse();
  const position = new Map(line.map((sha, i) => [sha, i]));
  const commits = await mainlineCommits(dir, head, layout.startingFolder.replace(/\/$/, ""));

  // Function group XML is read during the replay: it carries the function modules' signatures.
  const groupXml = new Set<string>();
  for (const c of commits)
    for (const ch of c.changes)
      if (ch.status !== "D" && ch.path.endsWith(".fugr.xml") && ownerOfPath(ch.path, layout)?.type === "FUGR")
        groupXml.add(ch.blob);
  const xmlBlobs = await readBlobs(dir, groupXml);

  const objects = new Map<string, ObjectHistory>();
  const files = new Map<string, Map<string, string>>();
  const fmAttrs = new Map<string, ObjectAttrs>();
  const replayed: ReplayedCommit[] = [];
  const stats = {
    mainlineCommits: line.length,
    commitsWithoutObjects: 0,
    filesOutsideObjects: 0,
    fileChanges: 0,
  };

  for (const c of commits) {
    const touched = new Set<string>();
    const owners = new Map<string, FileOwner>();
    // Deletions first: a move to another folder is a delete plus an add of the same file name, and
    // git lists them by path, so the add can come first.
    const changes = [...c.changes].sort((a, b) => Number(a.status !== "D") - Number(b.status !== "D"));
    for (const ch of changes) {
      const owner = ownerOfPath(ch.path, layout);
      if (!owner) {
        stats.filesOutsideObjects++;
        continue;
      }
      stats.fileChanges++;
      owners.set(owner.key, owner);
      const fm = files.get(owner.key) ?? new Map<string, string>();
      files.set(owner.key, fm);
      if (ch.status === "D") fm.delete(owner.fileName);
      else fm.set(owner.fileName, ch.blob);
      touched.add(owner.key);

      if (owner.type === "FUGR" && owner.fileName.endsWith(".fugr.xml")) {
        const blob = ch.status === "D" ? undefined : xmlBlobs.get(ch.blob);
        const sigs = blob ? signatures(text(blob), owner.name) : new Map<string, ObjectAttrs>();
        for (const [key, attrs] of sigs) {
          if (JSON.stringify(fmAttrs.get(key)) !== JSON.stringify(attrs)) touched.add(key);
          fmAttrs.set(key, attrs);
        }
      }
    }

    const items: ReplayedItem[] = [];
    for (const key of [...touched].sort()) {
      const owner = owners.get(key);
      let hist = objects.get(key);
      const fm = files.get(key);
      if (!hist) {
        if (!fm || fm.size === 0) continue;
        hist = { key, type: key.slice(0, 4), package: owner?.package ?? opts.rootPackage, versions: [] };
        objects.set(key, hist);
      }
      if (owner) hist.package = owner.package;
      const prev = hist.versions[hist.versions.length - 1];
      if (!fm || fm.size === 0) {
        if (prev && !prev.deleted) {
          hist.versions.push({ v: prev.v + 1, commit: c.sha, blobs: {}, deleted: true });
          items.push({ key, v: prev.v + 1, op: "delete" });
        }
        continue;
      }
      const blobs = sorted(fm);
      const attrs =
        hist.type === "FUNC"
          ? (fmAttrs.get(key) ?? { group: owner?.group ?? (prev?.attrs?.group as string | undefined) })
          : undefined;
      if (
        prev &&
        !prev.deleted &&
        sameBlobs(prev.blobs, blobs) &&
        JSON.stringify(prev.attrs) === JSON.stringify(attrs)
      )
        continue;
      const v = (prev?.v ?? 0) + 1;
      hist.versions.push(attrs ? { v, commit: c.sha, blobs, attrs } : { v, commit: c.sha, blobs });
      items.push({ key, v, op: "modify" });
    }

    if (items.length === 0) {
      stats.commitsWithoutObjects++;
      continue;
    }
    replayed.push({
      sha: c.sha,
      author: c.author,
      authorDate: c.authorDate,
      commitDate: c.commitDate,
      message: c.message,
      position: position.get(c.sha) ?? -1,
      items,
    });
  }

  const releases = await releasePoints(dir, replayed, position, opts);
  return {
    repo: opts.repo,
    head,
    layout,
    objects: [...objects.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    commits: replayed,
    releases,
    stats,
  };
}

/** Tags on the first-parent line, oldest first; synthetic points when there are too few. */
async function releasePoints(
  dir: string,
  commits: ReplayedCommit[],
  position: Map<string, number>,
  opts: ReplayOptions,
): Promise<Release[]> {
  const tags = (await tagsByDate(dir))
    .filter((t) => position.has(t.commit))
    .map((t) => ({
      name: t.tag,
      commit: t.commit,
      position: position.get(t.commit) as number,
      date: t.date,
      synthetic: false,
    }))
    .sort((a, b) => a.position - b.position || (a.name < b.name ? -1 : 1));
  // Two tags on one commit are one release point.
  const unique = tags.filter((t, i) => i === 0 || tags[i - 1]?.position !== t.position);
  if (unique.length >= (opts.minTags ?? 3)) return unique;

  const every = opts.releaseEvery ?? 15;
  const out: Release[] = [];
  for (let i = every - 1; i < commits.length; i += every) {
    const c = commits[i] as ReplayedCommit;
    out.push({
      name: `R${out.length + 1}`,
      commit: c.sha,
      position: c.position,
      date: c.commitDate,
      synthetic: true,
    });
  }
  return out;
}
