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
  const byKey = new Map(L.objects.map((o) => [o.key, o]));
  const todo: Array<{ type: string; ver: ObjectVersion; meta: BlobMeta }> = [];
  const seen = new Set<string>();
  for (const [key, v] of wanted) {
    const id = `${key}#${v}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const ver = byKey.get(key)?.versions.find((x) => x.v === v);
    if (!ver || ver.files || ver.deleted) continue;
    const meta = blobMeta(ver);
    if (meta) todo.push({ type: key.slice(0, 4), ver, meta });
  }

  const perRepo = new Map<string, Set<string>>();
  for (const t of todo) {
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

  for (const { type, ver, meta } of todo) {
    const files: Record<string, string> = {};
    const binary: string[] = [];
    for (const [name, id] of Object.entries(meta.blobs)) {
      const buf = blobs.get(id);
      if (!buf) throw new Error(`blob ${id} of ${name} is missing from ${meta.repo}`);
      // Images and other binary MIME data stay out of the workspace; the version lists them.
      if (isBinary(buf)) binary.push(name);
      else files[name] = text(buf);
    }
    ver.files = files;
    if (binary.length > 0) ver.meta = { ...ver.meta, binary };
    const xmlName = mainXml(type, files);
    if (xmlName) {
      const md = parseMetadata(type, files[xmlName] as string);
      if (md.ddic) ver.ddic = md.ddic;
      if (md.attrs) {
        const attrs = Object.fromEntries(Object.entries(md.attrs).filter(([, x]) => x !== undefined));
        ver.attrs = { ...attrs, ...ver.attrs };
      }
    }
  }
  return todo.length;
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
