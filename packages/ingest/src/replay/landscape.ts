import type { ChangeSet, Landscape, ObjectVersion, RepoObject, SystemState } from "@triage/core";
import type { Release, RepoHistory } from "./replay";

/**
 * Replayed histories as one landscape: every change is a released transport from DEV. QAS holds
 * each repository at its second-latest release point (tag N-1), PRD at the third-latest (tag N-2),
 * DEV at HEAD. A change reached QAS with the first release that contains it, and PRD one release
 * later. Versions keep only blob ids (`meta.blobs`); hydrate.ts loads their files when needed.
 */

export interface SystemIds {
  dev: string;
  qas: string;
  prd: string;
}

export interface LandscapeOptions {
  systems?: SystemIds | undefined;
  /** Number of the first replayed transport: `<DEV>K9<5 digits>`. Default 10001. */
  firstTransport?: number | undefined;
}

export interface ReplayedLandscape {
  objects: RepoObject[];
  transports: ChangeSet[];
  /** Explicit active versions in DEV; QAS and PRD follow from the imports. */
  state: Record<string, SystemState>;
  /** Objects two repositories both define: the first repository (in input order) keeps them. */
  collisions: string[];
  /** Transport id of each replayed commit, keyed `repo@sha`. */
  transportOf: Map<string, string>;
}

const utc = (iso: string): string => new Date(iso).toISOString();

/** An SAP-style user name from a git author name: upper case letters and digits, at most 12. */
export function userOf(author: string): string {
  const id = author
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase()
    .slice(0, 12);
  return id === "" ? "UNKNOWN" : id;
}

/** The pull request or issue a commit message names: the subject's `(#123)` or `pull request #123`. */
export function ticketOf(message: string): string | undefined {
  const subject = message.split("\n", 1)[0] ?? "";
  const pr = /\(#(\d+)\)\s*$/.exec(subject) ?? /pull request #(\d+)/i.exec(subject) ?? /#(\d+)/.exec(message);
  return pr ? `GH-${pr[1]}` : undefined;
}

/** A transport description is at most 60 characters in SAP. */
export function descriptionOf(message: string): string {
  const subject = (message.split("\n", 1)[0] ?? "").trim();
  return subject.length <= 60 ? subject : `${subject.slice(0, 59)}…`;
}

/** Index of the first release at or after a position, or -1. */
function containingRelease(releases: Release[], position: number): number {
  let lo = 0;
  let hi = releases.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((releases[mid] as Release).position >= position) {
      found = mid;
      hi = mid - 1;
    } else lo = mid + 1;
  }
  return found;
}

export function buildLandscape(histories: RepoHistory[], opts: LandscapeOptions = {}): ReplayedLandscape {
  const sys = opts.systems ?? { dev: "K4D", qas: "K4Q", prd: "K4P" };
  let next = opts.firstTransport ?? 10001;

  const all = histories.flatMap((h, repoIndex) =>
    h.commits.map((c) => ({ h, c, repoIndex, at: utc(c.commitDate) })),
  );
  all.sort((a, b) =>
    a.at === b.at ? a.repoIndex - b.repoIndex || a.c.position - b.c.position : a.at < b.at ? -1 : 1,
  );
  const transportOf = new Map<string, string>();
  for (const { h, c } of all) {
    if (next > 99999)
      throw new Error("more than 89,999 replayed transports do not fit SAP transport numbers");
    transportOf.set(`${h.repo}@${c.sha}`, `${sys.dev}K9${String(next).padStart(5, "0")}`);
    next++;
  }

  const owner = new Map<string, string>();
  const collisions: string[] = [];
  const objects: RepoObject[] = [];
  const devObjects: Record<string, number> = {};
  for (const h of histories) {
    for (const o of h.objects) {
      if (owner.has(o.key)) {
        collisions.push(`${o.key} (${owner.get(o.key)}, ${h.repo})`);
        continue;
      }
      owner.set(o.key, h.repo);
      const versions: ObjectVersion[] = o.versions.map((v) => {
        const ver: ObjectVersion = {
          v: v.v,
          transport: transportOf.get(`${h.repo}@${v.commit}`),
          meta: { repo: h.repo, commit: v.commit, blobs: v.blobs },
        };
        if (v.deleted) ver.deleted = true;
        if (v.attrs) ver.attrs = v.attrs;
        return ver;
      });
      objects.push({ key: o.key, package: o.package, versions });
      const last = o.versions[o.versions.length - 1];
      if (last && !last.deleted) devObjects[o.key] = last.v;
    }
  }

  const transports: ChangeSet[] = [];
  for (const { h, c, at } of all) {
    const id = transportOf.get(`${h.repo}@${c.sha}`) as string;
    const items = c.items.filter((i) => owner.get(i.key) === h.repo);
    if (items.length === 0) continue;
    const imported: ChangeSet["imported"] = {};
    const n = h.releases.length;
    const r = containingRelease(h.releases, c.position);
    // QAS is at release N-1: changes up to it are there, imported when their release was cut.
    if (r >= 0 && r <= n - 2) imported[sys.qas] = { rc: 0, at: utc((h.releases[r] as Release).date) };
    // PRD is at release N-2: a release reached PRD when the next one reached QAS.
    if (r >= 0 && r <= n - 3) imported[sys.prd] = { rc: 0, at: utc((h.releases[r + 1] as Release).date) };
    const user = userOf(c.author);
    transports.push({
      id,
      kind: "transport",
      description: descriptionOf(c.message),
      ticket: ticketOf(c.message),
      author: user,
      status: "released",
      tasks: [{ id: `${id}T`, owner: user, status: "released" }],
      exportedAt: at,
      sourceSystem: sys.dev,
      items: items.map((i) =>
        i.op === "delete" ? { key: i.key, v: i.v, op: "delete" } : { key: i.key, v: i.v, op: "modify" },
      ),
      customizing: [],
      imported,
      attributes: { repo: h.repo, commit: c.sha, authorName: c.author, message: c.message },
    });
  }

  return {
    objects,
    transports,
    state: { [sys.dev]: { objects: devObjects, customizing: [] } },
    collisions,
    transportOf,
  };
}

/**
 * Puts replayed objects and transports into a base landscape (the Kestrel fixture): its systems,
 * configuration, objects and transports stay; DEV's state gains the replayed HEAD versions.
 */
export function mergeInto(base: Landscape, replayed: ReplayedLandscape): Landscape {
  const keys = new Set(base.objects.map((o) => o.key));
  const ids = new Set(base.transports.map((t) => t.id));
  const clash =
    replayed.objects.find((o) => keys.has(o.key)) ?? replayed.transports.find((t) => ids.has(t.id));
  if (clash)
    throw new Error(
      `replayed data clashes with the base landscape: ${"key" in clash ? clash.key : clash.id}`,
    );
  const state: Record<string, SystemState> = { ...base.state };
  for (const [sid, st] of Object.entries(replayed.state)) {
    const cur = state[sid] ?? { objects: {}, customizing: [] };
    state[sid] = {
      ...cur,
      objects: { ...st.objects, ...cur.objects },
      customizing: [...cur.customizing, ...st.customizing],
    };
  }
  return {
    ...base,
    objects: [...base.objects, ...replayed.objects],
    transports: [...base.transports, ...replayed.transports],
    state,
  };
}
