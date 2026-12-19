import type { Landscape } from "../model/types";
import { type CleanCoreLevel, levelCounts } from "./levels";

/**
 * Clean-core levels over time (plan P10): how many of a system's objects sit at each level, month by
 * month, replaying its imports the way `deriveActive` does.
 */

export interface TrendPoint {
  /** The month, YYYY-MM: the state after that month's imports. */
  month: string;
  counts: Record<CleanCoreLevel, number>;
  /** Objects that use no SAP object. */
  none: number;
  objects: number;
  /** Transports imported that month. */
  imports: number;
}

export interface TrendOptions {
  /** Which objects count (a package, code objects only); all by default. */
  include?: ((key: string) => boolean) | undefined;
  /** The level of one version of an object; null when it uses no SAP object. */
  level: (key: string, v: number) => CleanCoreLevel | null;
  /** How many months to return, the latest last. */
  months?: number | undefined;
}

/** Imports into `sid` in the order they applied, with the month each happened. */
function importsOf(L: Landscape, sid: string) {
  return L.transports
    .map((t, idx) => ({ t, idx, at: t.imported[sid]?.at ?? (t.imported[sid] ? t.exportedAt : undefined) }))
    .filter((x) => x.t.imported[sid] !== undefined)
    .sort((a, b) => {
      const ka = a.at ?? "";
      const kb = b.at ?? "";
      return ka === kb ? a.idx - b.idx : ka < kb ? -1 : 1;
    });
}

export function levelTrend(L: Landscape, sid: string, o: TrendOptions): TrendPoint[] {
  const include = o.include ?? (() => true);
  const active = new Map<string, number>();
  const st = L.state[sid];
  if (st?.all !== undefined && st.all > 0)
    for (const obj of L.objects) {
      const v = obj.versions.find((x) => x.v === st.all);
      if (v && !v.transport && !v.deleted && include(obj.key)) active.set(obj.key, v.v);
    }
  const level = new Map<string, CleanCoreLevel | null>();
  const counts = levelCounts();
  let none = 0;
  const add = (key: string, v: number) => {
    const l = o.level(key, v);
    level.set(key, l);
    if (l) counts[l]++;
    else none++;
  };
  const remove = (key: string) => {
    if (!level.has(key)) return;
    const l = level.get(key);
    if (l) counts[l]--;
    else none--;
    level.delete(key);
  };
  for (const [key, v] of active) add(key, v);

  const points: TrendPoint[] = [];
  let month: string | undefined;
  let imports = 0;
  const snapshot = () => {
    if (month) points.push({ month, counts: { ...counts }, none, objects: level.size, imports });
  };
  for (const { t, at } of importsOf(L, sid)) {
    const m = at?.slice(0, 7);
    if (m && m !== month) {
      snapshot();
      month = m;
      imports = 0;
    }
    imports++;
    for (const item of t.items) {
      if (!include(item.key)) continue;
      remove(item.key);
      if (item.op !== "delete" && item.v !== undefined) add(item.key, item.v);
    }
  }
  // Versions the system is known to have outside any import win, as in deriveActive: the last
  // point is the system as it is now.
  for (const [key, v] of Object.entries(st?.objects ?? {})) {
    if (!include(key)) continue;
    remove(key);
    if (v > 0) add(key, v);
  }
  snapshot();
  return o.months ? points.slice(-o.months) : points;
}
