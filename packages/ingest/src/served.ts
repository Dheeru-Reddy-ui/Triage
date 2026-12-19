/**
 * The landscape a server's workspaces read until they connect their own systems (plan P7): the
 * Kestrel sample, plus the replayed history of five open-source abapGit repositories when
 * data/catalog has been built. The API and apps/worker both serve it, so a release's activities see
 * the landscape its reviews saw.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Landscape, LandscapeIndex, warmTarget } from "@triage/core";
import { prepareReview, realLandscape } from "./real";

export interface LandscapeSource {
  index(): LandscapeIndex;
  /** Loads what reviewing, planning or tracing against `target` reads (real code comes from git). */
  prepare(target: string): Promise<void>;
  /**
   * Whether `target`'s code has loaded within `ms`: true at once when it already has, false when it is
   * still loading after that (or failed). Asking starts the load, or joins the one under way.
   */
  readyWithin(target: string, ms: number): Promise<boolean>;
  /** Where the landscape comes from, for people. */
  about: string;
}

/** Indexes a landscape once and loads each system's code once (a failed load is tried again). */
export function landscapeSource(o: {
  landscape: () => Landscape;
  prepare?: ((target: string) => Promise<void>) | undefined;
  about?: string | undefined;
}): LandscapeSource {
  let idx: LandscapeIndex | undefined;
  const prepared = new Map<string, Promise<void>>();
  const prepare = (target: string): Promise<void> => {
    if (!o.prepare) return Promise.resolve();
    let p = prepared.get(target);
    if (!p) {
      p = o.prepare(target).catch((e: unknown) => {
        prepared.delete(target);
        throw e;
      });
      prepared.set(target, p);
    }
    return p;
  };
  return {
    index: () => {
      idx ??= new LandscapeIndex(o.landscape());
      return idx;
    },
    prepare,
    readyWithin: async (target, ms) => {
      if (!o.prepare) return true;
      const loaded = prepare(target).then(
        () => true,
        () => false,
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
      });
      try {
        return await Promise.race([loaded, late]);
      } finally {
        clearTimeout(timer);
      }
    },
    about: o.about ?? "the Kestrel Retail sample landscape",
  };
}

export interface ServedLog {
  info(data: object, msg: string): void;
  error(data: object, msg: string): void;
}

export interface Served {
  landscape: () => Landscape;
  prepare?: ((target: string) => Promise<void>) | undefined;
  about: string;
  real: boolean;
}

/**
 * The sample alone (`demo`), with the replayed history (`real`), or the history when it was built
 * (`auto`). With the history, each system's code loads from git on first use and is parsed once;
 * `preload` starts that for QA and production at once, so the first review doesn't wait.
 */
export function servedLandscape(
  sample: Landscape,
  o: { mode: "auto" | "demo" | "real"; root: string; log: ServedLog; preload?: boolean },
): Served {
  const catalog = join(o.root, "data", "catalog", "abap.json");
  const useReal = o.mode === "real" || (o.mode === "auto" && existsSync(catalog));
  if (!useReal) return { landscape: () => sample, about: "the Kestrel Retail sample landscape", real: false };
  const real = realLandscape(sample);
  const repos = real.catalog.repos.length;
  const about = `the Kestrel Retail sample with the history of ${repos} open-source abapGit repositories replayed as ${real.catalog.transports.length.toLocaleString("en")} transports`;
  const loaded = new Map<string, Promise<void>>();
  const prepare = (target: string) => {
    let p = loaded.get(target);
    if (!p) {
      p = prepareReview(real, target).then(async (n) => {
        o.log.info({ target, versions: n }, "real code loaded");
        // Parse the system once, yielding as it goes, so neither the first review nor a release
        // simulation parses it while other requests wait.
        const started = performance.now();
        const files = await warmTarget(real.landscape, target);
        o.log.info({ target, files, ms: Math.round(performance.now() - started) }, "code parsed for reviews");
      });
      loaded.set(target, p);
    }
    return p;
  };
  if (o.preload)
    for (const s of real.landscape.systems)
      if (s.role === "QAS" || s.role === "PRD")
        void prepare(s.sid).catch((e) => o.log.error({ err: e }, "loading code failed"));
  o.log.info(
    { transports: real.landscape.transports.length },
    "landscape: Kestrel sample plus replayed history",
  );
  return { landscape: () => real.landscape, prepare, about, real: true };
}
