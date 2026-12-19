import { deriveActive, type Landscape, type ObjectVersion } from "@triage/core";
import { parseMetadata } from "../abapgit/metadata";
import { readBlobs, text } from "../git/git";

/**
 * Loads the files of replayed versions from their repositories: `files`, plus the DDIC definition and
 * attributes read from the object's XML, so the gate sees the same shape as a seeded object.
 */

interface BlobMeta {
  repo: string;
  blobs: Record<string, string>;
}

function blobMeta(ver: ObjectVersion): BlobMeta | undefined {
  const m = ver.meta as Partial<BlobMeta> | undefined;
  return m && typeof m.repo === "string" && m.blobs && typeof m.blobs === "object"
    ? (m as BlobMeta)
    : undefined;
}

/** Binary: a NUL byte, or bytes that are not UTF-8, in the first 8 KB. */
export function isBinary(buf: Uint8Array): boolean {
  const head = buf.subarray(0, 8192);
  if (head.includes(0)) return true;
  try {
    // Streaming: a multi-byte character cut at the 8 KB boundary is not an error.
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: head.length < buf.length });
    return false;
  } catch {
    return true;
  }
}

/** File name of an object's main XML: `zcl_x.clas.xml`, `zgrp.fugr.xml`, `zpkg.devc.xml`. */
function mainXml(type: string, files: Record<string, string>): string | undefined {
  const suffix = `.${type.toLowerCase()}.xml`;
  return Object.keys(files)
    .filter((n) => n.endsWith(suffix) && n.indexOf(".") === n.length - suffix.length)
    .sort()[0];
}

interface Pending {
  key: string;
  type: string;
  ver: ObjectVersion;
  meta: BlobMeta;
}

/** The listed versions that still only name blobs, each once. */
function pendingOf(L: Pick<Landscape, "objects">, wanted: Iterable<readonly [string, number]>): Pending[] {
  const byKey = new Map(L.objects.map((o) => [o.key, o]));
  const todo: Pending[] = [];
  const seen = new Set<string>();
  for (const [key, v] of wanted) {
    const id = `${key}#${v}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const ver = byKey.get(key)?.versions.find((x) => x.v === v);
    if (!ver || ver.files || ver.deleted) continue;
    const meta = blobMeta(ver);
    if (meta) todo.push({ key, type: key.slice(0, 4), ver, meta });
  }
  return todo;
}

/** What a version is once its blobs are read: its files, and what its XML says. */
function loadedVersion(p: Pending, blobs: Map<string, Buffer>): Partial<ObjectVersion> {
  const files: Record<string, string> = {};
  const binary: string[] = [];
  for (const [name, id] of Object.entries(p.meta.blobs)) {
    const buf = blobs.get(id);
    if (!buf) throw new Error(`blob ${id} of ${name} is missing from ${p.meta.repo}`);
    // Images and other binary MIME data stay out of the workspace; the version lists them.
    if (isBinary(buf)) binary.push(name);
    else files[name] = text(buf);
  }
  const out: Partial<ObjectVersion> = { files };
  if (binary.length > 0) out.meta = { ...p.ver.meta, binary };
  const xmlName = mainXml(p.type, files);
  if (xmlName) {
    const md = parseMetadata(p.type, files[xmlName] as string);
    if (md.ddic) out.ddic = md.ddic;
    if (md.attrs) {
      const attrs = Object.fromEntries(Object.entries(md.attrs).filter(([, x]) => x !== undefined));
      out.attrs = { ...attrs, ...p.ver.attrs };
    }
  }
  return out;
}

/** Reads the blobs of `todo`, `size` versions at a time, and hands over each batch. */
async function inBatches(
  repos: Record<string, string>,
  todo: Pending[],
  size: number,
  each: (batch: Array<{ p: Pending; loaded: Partial<ObjectVersion> }>) => void | Promise<void>,
): Promise<void> {
  for (let at = 0; at < todo.length; at += size) {
    const part = todo.slice(at, at + size);
    const perRepo = new Map<string, Set<string>>();
    for (const t of part) {
      const set = perRepo.get(t.meta.repo) ?? new Set<string>();
      for (const b of Object.values(t.meta.blobs)) set.add(b);
      perRepo.set(t.meta.repo, set);
    }
    const blobs = new Map<string, Buffer>();
    for (const [repo, ids] of perRepo) {
      const dir = repos[repo];
      if (!dir) throw new Error(`no clone given for repository ${repo}`);
      for (const [id, buf] of await readBlobs(dir, ids)) blobs.set(id, buf);
    }
    await each(part.map((p) => ({ p, loaded: loadedVersion(p, blobs) })));
  }
}

/**
 * Loads every listed version that still only names blobs. `repos` maps a repository id to its
 * clone. Returns how many versions were loaded.
 */
/** Only the objects are read, so a replayed landscape can be hydrated before it gets its systems. */
export async function hydrate(
  L: Pick<Landscape, "objects">,
  repos: Record<string, string>,
  wanted: Iterable<readonly [string, number]>,
): Promise<number> {
  const todo = pendingOf(L, wanted);
  await inBatches(repos, todo, Number.POSITIVE_INFINITY, (batch) => {
    for (const { p, loaded } of batch) Object.assign(p.ver, loaded);
  });
  return todo.length;
}

/**
 * Every listed version with its files, `size` at a time, without keeping the files of versions
 * that weren't loaded: those come as copies the landscape doesn't hold on to, so a pass over a
 * system's whole history needs no more memory than one batch. Returns how many versions it saw.
 */
export async function eachVersion(
  L: Pick<Landscape, "objects">,
  repos: Record<string, string>,
  wanted: Iterable<readonly [string, number]>,
  each: (batch: Array<readonly [key: string, ver: ObjectVersion]>) => void | Promise<void>,
  size = 500,
): Promise<number> {
  const byKey = new Map(L.objects.map((o) => [o.key, o]));
  const list = [...new Map([...wanted].map(([k, v]) => [`${k}#${v}`, [k, v] as const])).values()];
  // Which versions to read is decided first: a review may load some of them meanwhile, and they
  // are read again rather than missed.
  const todo = pendingOf(L, list);
  const reading = new Set(todo.map((p) => `${p.key}#${p.ver.v}`));
  const ready: Array<readonly [string, ObjectVersion]> = [];
  for (const [key, v] of list) {
    if (reading.has(`${key}#${v}`)) continue;
    const ver = byKey.get(key)?.versions.find((x) => x.v === v);
    if (ver && !ver.deleted) ready.push([key, ver]);
  }
  for (let at = 0; at < ready.length; at += size) await each(ready.slice(at, at + size));
  await inBatches(repos, todo, size, (batch) =>
    each(batch.map(({ p, loaded }) => [p.key, { ...p.ver, ...loaded }] as const)),
  );
  return ready.length + todo.length;
}

/**
 * Every version `target` has had: the base state, each import's versions and the versions the
 * state names explicitly.
 */
export function historyVersions(L: Landscape, target: string): Array<[string, number]> {
  const out: Array<[string, number]> = [];
  const st = L.state[target];
  if (st?.all !== undefined && st.all > 0)
    for (const o of L.objects) {
      const v = o.versions.find((x) => x.v === st.all);
      if (v && !v.transport && !v.deleted) out.push([o.key, v.v]);
    }
  for (const t of L.transports) {
    if (!t.imported[target]) continue;
    for (const i of t.items) if (i.op !== "delete" && i.v !== undefined) out.push([i.key, i.v]);
  }
  for (const [key, v] of Object.entries(st?.objects ?? {})) if (v > 0) out.push([key, v]);
  return out;
}

/**
 * The versions a review against `target` can read: what is active there now and what every change
 * not yet imported there carries.
 */
export function reviewVersions(L: Landscape, target: string): Array<[string, number]> {
  const out: Array<[string, number]> = [...deriveActive(L, target)];
  for (const t of L.transports) {
    if (t.imported[target]) continue;
    for (const i of t.items) if (i.v !== undefined) out.push([i.key, i.v]);
  }
  return out;
}
