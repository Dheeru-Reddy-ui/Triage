import { join } from "node:path";
import {
  cloneDir,
  loadSources,
  presentSizes,
  readBlobs,
  readZip,
  text,
  treeAt,
  type ZipEntry,
} from "@triage/ingest";

/**
 * The real integration sources set I mutates, read from the local git store at the commits
 * `data/sources.json` pins: the CAP samples' `mta.yaml`, CDS and EDMX files as text, and the iFlow
 * archives of SAP's integration recipes as zip entries (a content package's nested archives one by
 * one). Nothing is fetched: what the ingest step stored is what there is.
 */

export interface CapSource {
  source: string;
  commit: string;
  /** Path to text: `mta.yaml`, `.cds` and `.edmx` files. */
  files: Map<string, string>;
}

export interface IflowArchive {
  source: string;
  commit: string;
  /** Archive path, with `!entry` for an iFlow nested in a content package. */
  path: string;
  entries: ZipEntry[];
}

export interface IntegrationSources {
  cap: CapSource[];
  iflows: IflowArchive[];
}

const isZip = (b: Buffer) => b.length >= 4 && b.readUInt32LE(0) === 0x04034b50;
const hasIflow = (entries: ZipEntry[]) => entries.some((e) => e.name.endsWith(".iflw"));

export async function loadIntegrationSources(root: string): Promise<IntegrationSources> {
  const out: IntegrationSources = { cap: [], iflows: [] };
  for (const s of loadSources(join(root, "data", "sources.json")).sources) {
    if (s.kind !== "cap" && s.kind !== "cpi") continue;
    const dir = cloneDir(s, root);
    const tree = await treeAt(dir, s.commit);
    if (s.kind === "cap") {
      const files = tree.filter(
        (f) =>
          (s.prefix === undefined || f.path.startsWith(s.prefix)) &&
          (/(^|\/)mta\.yaml$/.test(f.path) || f.path.endsWith(".cds") || f.path.endsWith(".edmx")),
      );
      const blobs = await readBlobs(
        dir,
        files.map((f) => f.id),
      );
      const map = new Map<string, string>();
      for (const f of files) {
        const b = blobs.get(f.id);
        if (b) map.set(f.path, text(b));
      }
      out.cap.push({ source: s.id, commit: s.commit, files: map });
      continue;
    }
    const zips = tree.filter((f) => f.path.startsWith(s.prefix) && f.path.toLowerCase().endsWith(".zip"));
    const sizes = await presentSizes(
      dir,
      zips.map((z) => z.id),
    );
    const take = zips.filter((z) => (sizes.get(z.id) ?? Number.POSITIVE_INFINITY) <= s.maxZipBytes);
    const blobs = await readBlobs(
      dir,
      take.map((z) => z.id),
    );
    for (const z of take) {
      const buf = blobs.get(z.id);
      if (!buf) continue;
      let entries: ZipEntry[];
      try {
        entries = readZip(buf);
      } catch {
        continue; // the catalog reports it as skipped
      }
      if (hasIflow(entries)) {
        out.iflows.push({ source: s.id, commit: s.commit, path: z.path, entries });
        continue;
      }
      for (const n of entries.filter((e) => isZip(e.data))) {
        try {
          const inner = readZip(n.data);
          if (hasIflow(inner))
            out.iflows.push({ source: s.id, commit: s.commit, path: `${z.path}!${n.name}`, entries: inner });
        } catch {
          // as above
        }
      }
    }
  }
  return out;
}
