import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CleanCoreCatalog, type CleanCoreLevel, objectCleanCore, resolveConfig } from "@triage/core";
import { toLandscape } from "../run/gate-eval";
import { loadSet } from "../run/sets";

/**
 * Set G's clean-core labels (evals/golden/clean-core.labels.json): for every code object a G change
 * ships, its level and the SAP objects it uses, written from an independent scan of the code and
 * checked by hand. The advisor is correct on an object when it reaches the same level through the
 * same SAP objects.
 */

export interface GoldLabel {
  scenario: string;
  object: string;
  v: number;
  level: CleanCoreLevel | null;
  /** Each SAP object once, `|w` for a write. */
  uses: string[];
}

export interface GoldFile {
  about: string;
  /** The Cloudification Repository commit the labels were written against. */
  catalog: string;
  labels: GoldLabel[];
}

export interface GoldResult {
  id: string;
  object: string;
  v: number;
  expected: CleanCoreLevel | null;
  level: CleanCoreLevel | null;
  missing: string[];
  extra: string[];
  correct: boolean;
}

export function loadGold(root: string): GoldFile {
  return JSON.parse(readFileSync(join(root, "evals/golden/clean-core.labels.json"), "utf8")) as GoldFile;
}

export function goldLevels(root: string, catalog: CleanCoreCatalog): GoldResult[] {
  const gold = loadGold(root);
  const byId = new Map(loadSet("G").scenarios.map((s) => [s.id, s]));
  const customer = resolveConfig(undefined).customerNamespace;
  const landscapes = new Map<string, ReturnType<typeof toLandscape>>();
  return gold.labels.map((l) => {
    const sc = byId.get(l.scenario);
    if (!sc) throw new Error(`${l.scenario} is labelled but isn't in set G`);
    let L = landscapes.get(sc.id);
    if (!L) {
      L = toLandscape(sc);
      landscapes.set(sc.id, L);
    }
    const ver = L.objects.find((o) => o.key === l.object)?.versions.find((x) => x.v === l.v);
    if (!ver) throw new Error(`${l.scenario} has no ${l.object} v${l.v}`);
    const r = objectCleanCore(l.object, ver, { catalog, customer });
    const got = new Set(r.uses.map((u) => `${u.object}${u.write ? "|w" : ""}`));
    const want = new Set(l.uses);
    const missing = [...want].filter((u) => !got.has(u));
    const extra = [...got].filter((u) => !want.has(u));
    return {
      id: l.scenario,
      object: l.object,
      v: l.v,
      expected: l.level,
      level: r.level,
      missing,
      extra,
      correct: r.level === l.level && missing.length === 0 && extra.length === 0,
    };
  });
}
