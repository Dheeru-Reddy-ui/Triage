import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AbapPart,
  abapCatalog,
  type BtpPart,
  buildAbap,
  buildCap,
  buildCpi,
  buildCr,
  type CpiPart,
  writeJson,
} from "../catalog";
import { type CrCatalog, diffCatalogs } from "../cr/cloudification";
import { gitText } from "../git/git";
import {
  type AbapGitSource,
  type CrSource,
  cloneDir,
  fetchSource,
  loadSources,
  repoRoot,
  type Source,
} from "../sources";

/**
 * pnpm ingest fetch   clone the pinned sources and fetch the blobs they need (network)
 * pnpm ingest build   build data/catalog from the local clones (offline)
 * pnpm ingest all     both
 * pnpm ingest sync-cr fetch the latest Cloudification Repository, rebuild its catalog and record what
 *                     changed since the last one (the daily sync); --pin also moves the pin in
 *                     data/sources.json to that commit
 * Options: --only id1,id2
 */

const args = process.argv.slice(2);
const cmd = args[0] ?? "all";
const only = args.includes("--only")
  ? new Set((args[args.indexOf("--only") + 1] ?? "").split(","))
  : undefined;
const root = repoRoot();
const out = join(root, "data", "catalog");
const all = loadSources().sources.filter((s) => !only || only.has(s.id));
const log = (m: string) => process.stdout.write(`${m}\n`);

async function timed<T>(label: string, f: () => Promise<T>): Promise<[T, number]> {
  const t0 = performance.now();
  const r = await f();
  const ms = Math.round(performance.now() - t0);
  log(`${label}: ${(ms / 1000).toFixed(1)} s`);
  return [r, ms];
}

async function fetchAll(sources: Source[]): Promise<void> {
  for (const s of sources)
    await timed(`fetch ${s.id}`, () => fetchSource(s, cloneDir(s, root), (m) => log(`  ${s.id}: ${m}`)));
}

async function build(sources: Source[]): Promise<void> {
  const timings: Record<string, number> = {};
  const hashes: Record<string, string> = {};
  const summary: Record<string, unknown> = {};

  const abapSources = sources.filter((s): s is AbapGitSource => s.kind === "abapgit");
  if (abapSources.length > 0) {
    const [part, ms] = await timed("replay abapGit repositories", () =>
      buildAbap(abapSources.map((source) => ({ source, dir: cloneDir(source, root) }))),
    );
    timings.abap = ms;
    hashes["abap.json"] = writeJson(out, "abap.json", abapCatalog(part));
    summary.abap = abapSummary(part);
  }
  const cpi: CpiPart[] = [];
  const btp: BtpPart[] = [];
  let cr: CrCatalog | undefined;
  for (const s of sources) {
    const dir = cloneDir(s, root);
    if (s.kind === "cpi") {
      const [p, ms] = await timed(`parse ${s.id}`, () => buildCpi(s, dir));
      timings[s.id] = ms;
      cpi.push(p);
    } else if (s.kind === "cap") {
      const [p, ms] = await timed(`parse ${s.id}`, () => buildCap(s, dir));
      timings[s.id] = ms;
      btp.push(p);
    } else if (s.kind === "cloudification") {
      const [p, ms] = await timed(`parse ${s.id}`, () => buildCr(s, dir));
      timings[s.id] = ms;
      cr = p;
    }
  }
  if (cpi.length > 0) {
    hashes["cpi.json"] = writeJson(out, "cpi.json", { format: 1, sources: cpi });
    summary.cpi = cpi.map((p) => ({
      source: p.source,
      archives: p.archives,
      notFetched: p.notFetched,
      iflows: p.iflows.length,
      valueMappings: p.valueMappings.length,
      adapters: p.iflows.reduce((n, f) => n + f.adapters.length, 0),
      steps: p.iflows.reduce((n, f) => n + f.steps.length, 0),
      scripts: p.iflows.reduce((n, f) => n + f.scripts.length, 0),
      externalizedParameters: p.iflows.reduce((n, f) => n + f.parameterRefs.length, 0),
      securityRefs: p.iflows.reduce((n, f) => n + f.securityRefs.length, 0),
      skipped: p.skipped.length,
    }));
  }
  if (btp.length > 0) {
    hashes["btp.json"] = writeJson(out, "btp.json", { format: 1, sources: btp });
    summary.btp = btp.map((p) => ({
      source: p.source,
      mta: p.mta.length,
      mtaModules: p.mta.reduce((n, m) => n + m.model.modules.length, 0),
      mtaResources: p.mta.reduce((n, m) => n + m.model.resources.length, 0),
      cdsFiles: p.cds.length,
      cdsEntities: p.cds.reduce(
        (n, c) => n + c.model.entities.length + c.model.services.reduce((k, s) => k + s.entities.length, 0),
        0,
      ),
      cdsServices: p.cds.reduce((n, c) => n + c.model.services.length, 0),
      edmx: p.edmx.length,
      edmxEntityTypes: p.edmx.reduce((n, e) => n + e.model.entityTypes.length, 0),
      errors: p.errors,
    }));
  }
  if (cr) {
    hashes["cloudification.json"] = writeJson(out, "cloudification.json", cr);
    const byState: Record<string, number> = {};
    for (const e of cr.entries) byState[e.state] = (byState[e.state] ?? 0) + 1;
    summary.cloudification = { commit: cr.commit, entries: cr.entries.length, byState };
  }
  // A build of some sources (--only) keeps what the summary says about the others.
  const previous = (() => {
    try {
      return JSON.parse(readFileSync(join(out, "summary.json"), "utf8")) as {
        summary?: Record<string, unknown>;
        hashes?: Record<string, string>;
        timingsMs?: Record<string, number>;
      };
    } catch {
      return {};
    }
  })();
  writeJson(out, "summary.json", {
    summary: { ...previous.summary, ...summary },
    hashes: { ...previous.hashes, ...hashes },
    timingsMs: { ...previous.timingsMs, ...timings },
  });
  log(JSON.stringify({ summary, hashes }, null, 2));
}

function abapSummary(part: AbapPart) {
  const L = part.landscape;
  const versions = L.objects.reduce((n, o) => n + o.versions.length, 0);
  const atHead = Object.keys(L.state.K4D?.objects ?? {}).length;
  const byType: Record<string, number> = {};
  for (const o of L.objects) byType[o.key.slice(0, 4)] = (byType[o.key.slice(0, 4)] ?? 0) + 1;
  const queued = (sid: string) => L.transports.filter((t) => !t.imported[sid]).length;
  return {
    objects: L.objects.length,
    objectsAtHead: atHead,
    objectVersions: versions,
    transports: L.transports.length,
    transportsNotInQas: queued("K4Q"),
    transportsNotInPrd: queued("K4P"),
    collisions: L.collisions,
    byType,
    repos: part.histories.map((h) => {
      const n = h.releases.length;
      return {
        repo: h.repo,
        head: h.head,
        objects: h.objects.length,
        versions: h.objects.reduce((k, o) => k + o.versions.length, 0),
        transports: h.commits.length,
        mainlineCommits: h.stats.mainlineCommits,
        releases: n,
        synthetic: h.releases[0]?.synthetic ?? false,
        qas: h.releases[n - 2]?.name,
        prd: h.releases[n - 3]?.name,
      };
    }),
  };
}

/** Daily sync: the latest commit of the Cloudification Repository's default branch. */
async function syncCloudification(pin: boolean): Promise<void> {
  const file = join(root, "data", "sources.json");
  const doc = loadSources(file);
  const source = doc.sources.find((s): s is CrSource => s.kind === "cloudification");
  if (!source) throw new Error("no cloudification source in data/sources.json");
  const dir = cloneDir(source, root);
  await fetchSource(source, dir, (m) => log(`  ${m}`));
  await gitText(dir, ["fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", "HEAD"], {
    network: true,
  });
  const latest = (await gitText(dir, ["rev-parse", "FETCH_HEAD"])).trim();
  const current: CrSource = { ...source, commit: latest };
  await fetchSource(current, dir, (m) => log(`  ${m}`));
  const next = await buildCr(current, dir);
  const prevFile = join(out, "cloudification.json");
  const prev = existsSync(prevFile) ? (JSON.parse(readFileSync(prevFile, "utf8")) as CrCatalog) : undefined;
  const changes = prev ? diffCatalogs(prev, next) : [];
  writeJson(out, "cloudification.json", next);
  const day = new Date().toISOString().slice(0, 10);
  const record = {
    day,
    from: prev?.commit,
    to: latest,
    entries: next.entries.length,
    changed: changes.length,
    added: changes.filter((c) => c.from === undefined).length,
    removed: changes.filter((c) => c.to === undefined).length,
    reclassified: changes.filter((c) => c.from !== undefined && c.to !== undefined && c.from !== c.to).length,
    successorsChanged: changes.filter((c) => c.successorsChanged).length,
    changes,
  };
  writeJson(join(out, "cloudification-changes"), `${day}-${latest.slice(0, 12)}.json`, record);
  const { changes: _, ...head } = record;
  log(JSON.stringify(head, null, 2));
  if (pin && latest !== source.commit) {
    const text = readFileSync(file, "utf8").replace(source.commit, latest);
    writeFileSync(file, text);
    log(`pinned ${source.id} to ${latest}`);
  }
}

async function main() {
  if (cmd === "sync-cr") return syncCloudification(args.includes("--pin"));
  if (!["fetch", "build", "all"].includes(cmd))
    throw new Error(`unknown command ${cmd}: fetch | build | all | sync-cr`);
  if (cmd === "fetch" || cmd === "all") await fetchAll(all);
  if (cmd === "build" || cmd === "all") await build(all);
}

main().catch((e: unknown) => {
  process.stderr.write(`${(e as Error).stack ?? String(e)}\n`);
  process.exit(1);
});
