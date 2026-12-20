import { deriveActive } from "../model/landscape";
import type { ChangeSet, Landscape, SystemInfo, SystemRole } from "../model/types";

/**
 * Delivery over a landscape's import history (plan P7: dashboard, landscape screen): the transport
 * routes, what waits for a system, where a system drifted from the route, and DORA's delivery
 * metrics. Pure functions of the landscape; the clock is a parameter.
 */

const ROLE_ORDER: Record<SystemRole, number> = { SBX: -1, DEV: 0, QAS: 1, PRD: 2 };

/** One transport route per line (N, N+1): DEV → QAS → PRD, sandboxes left out. */
export function routes(L: Landscape): Array<{ line: SystemInfo["line"]; systems: string[] }> {
  const lines = new Map<SystemInfo["line"], SystemInfo[]>();
  for (const s of L.systems) {
    if (s.role === "SBX") continue;
    const list = lines.get(s.line) ?? [];
    list.push(s);
    lines.set(s.line, list);
  }
  return [...lines].map(([line, list]) => ({
    line,
    // Stable: systems of one role keep landscape order.
    systems: list
      .map((s, i) => ({ s, i }))
      .sort((a, b) => ROLE_ORDER[a.s.role] - ROLE_ORDER[b.s.role] || a.i - b.i)
      .map(({ s }) => s.sid),
  }));
}

/** The system before `sid` on its route (DEV for QAS, QAS for PRD), if any. */
export function previousOnRoute(L: Landscape, sid: string): string | undefined {
  for (const r of routes(L)) {
    const i = r.systems.indexOf(sid);
    if (i > 0) return r.systems[i - 1];
  }
  return undefined;
}

export interface PendingChange {
  id: string;
  exportedAt?: string | undefined;
  /** Already in the system before the target on the route (tested in QA, for production). */
  inPrevious: boolean;
}

/**
 * Released transports not yet imported into `target`, oldest export first. iFlow packages and MTAs
 * aren't imported through TMS: a release deploys them (M6).
 */
export function pendingFor(L: Landscape, target: string): PendingChange[] {
  const prev = previousOnRoute(L, target);
  const source = L.systems.find((s) => s.role === "DEV" && s.line === lineOf(L, target))?.sid;
  return L.transports
    .filter((t) => t.kind === "transport" && t.status === "released" && !t.imported[target])
    .map((t) => ({
      id: t.id,
      exportedAt: t.exportedAt,
      inPrevious: prev !== undefined && (prev === source ? true : Boolean(t.imported[prev])),
    }))
    .sort((a, b) => (a.exportedAt ?? "").localeCompare(b.exportedAt ?? ""));
}

function lineOf(L: Landscape, sid: string): SystemInfo["line"] | undefined {
  return L.systems.find((s) => s.sid === sid)?.line;
}

export type DriftKind = "skipped_stage" | "direct_customizing" | "ahead_of_route";

export interface DriftAlert {
  system: string;
  kind: DriftKind;
  detail: string;
  transport?: string | undefined;
  object?: string | undefined;
}

/**
 * Where a system left its route: a transport imported without passing the system before it,
 * customizing changed directly in the system, or an object at a version the previous system never
 * had. Changes waiting in QA for production are the normal pipeline, not drift.
 */
export function driftAlerts(L: Landscape, limit = 50): DriftAlert[] {
  const out: DriftAlert[] = [];
  for (const r of routes(L)) {
    for (let i = 1; i < r.systems.length; i++) {
      const sid = r.systems[i] as string;
      const prev = r.systems[i - 1] as string;
      const prevRole = L.systems.find((s) => s.sid === prev)?.role;
      // DEV is where changes are made: everything released passed it.
      if (prevRole !== "DEV") {
        for (const t of L.transports) {
          if (t.imported[sid] && !t.imported[prev])
            out.push({
              system: sid,
              kind: "skipped_stage",
              transport: t.id,
              detail: `${t.id} was imported into ${sid} without passing ${prev}`,
            });
        }
        const here = deriveActive(L, sid);
        const there = deriveActive(L, prev);
        const reached = new Set<string>();
        for (const t of L.transports) if (t.imported[sid]) for (const it of t.items) reached.add(it.key);
        for (const [key, v] of here) {
          const p = there.get(key);
          if (p !== undefined && v > p && !reached.has(key))
            out.push({
              system: sid,
              kind: "ahead_of_route",
              object: key,
              detail: `${key} is at version ${v} in ${sid} but ${p} in ${prev}, and no transport explains it`,
            });
        }
      }
      for (const c of L.state[sid]?.customizing ?? [])
        if (c.direct)
          out.push({
            system: sid,
            kind: "direct_customizing",
            detail: `${c.table} ${c.key} was changed directly in ${sid}, not by a transport`,
          });
    }
  }
  return out.slice(0, limit);
}

export interface DeliveryMetrics {
  target: string;
  days: number;
  from: string;
  to: string;
  /** Import runs into the target: transports imported at the same moment are one deployment. */
  deployments: number;
  deploymentDays: number;
  perWeek: number;
  /** Transports imported into the target in the window. */
  changes: number;
  /** From export (release in development) to import into the target. */
  leadTimeHours: { median: number; p90: number } | null;
  /** Imports that ended with RC 8 or 12. */
  failedImports: number;
  /** Failed imports over transports imported; null when nothing was imported. */
  changeFailureRate: number | null;
  /** Per week of the window, oldest first: the week's first day (UTC), its deployments and transports. */
  weekly: Array<{ week: string; deployments: number; changes: number }>;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i] as number;
}

/**
 * DORA's delivery metrics from the import history into `target` over the `days` before `now`.
 * Time to restore needs incidents (P14), so it isn't computed here.
 */
export function deliveryMetrics(L: Landscape, target: string, now: Date, days = 90): DeliveryMetrics {
  const to = now.getTime();
  const from = to - days * 86_400_000;
  const inWindow: Array<{ t: ChangeSet; at: number; rc: number }> = [];
  for (const t of L.transports) {
    const imp = t.imported[target];
    if (!imp?.at) continue;
    const at = Date.parse(imp.at);
    if (Number.isFinite(at) && at >= from && at <= to) inWindow.push({ t, at, rc: imp.rc });
  }
  const runs = new Set(inWindow.map((x) => x.at));
  const dayKeys = new Set(inWindow.map((x) => new Date(x.at).toISOString().slice(0, 10)));
  const lead = inWindow
    .map((x) => (x.t.exportedAt ? (x.at - Date.parse(x.t.exportedAt)) / 3_600_000 : Number.NaN))
    .filter((h) => Number.isFinite(h) && h >= 0)
    .sort((a, b) => a - b);
  const failed = inWindow.filter((x) => x.rc >= 8).length;
  // Weeks counted back from the end of the window, so the last bucket is always the current week.
  const weeks = Math.max(1, Math.ceil(days / 7));
  const weekly = Array.from({ length: weeks }, (_, i) => ({
    week: new Date(to - (weeks - i) * 7 * 86_400_000).toISOString().slice(0, 10),
    runs: new Set<number>(),
    changes: 0,
  }));
  for (const x of inWindow) {
    const w =
      weekly[Math.min(weeks - 1, Math.max(0, weeks - 1 - Math.floor((to - x.at) / (7 * 86_400_000))))];
    if (!w) continue;
    w.runs.add(x.at);
    w.changes++;
  }
  return {
    target,
    days,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    deployments: runs.size,
    deploymentDays: dayKeys.size,
    perWeek: Math.round((runs.size / (days / 7)) * 100) / 100,
    changes: inWindow.length,
    leadTimeHours: lead.length
      ? { median: Math.round(quantile(lead, 0.5) * 10) / 10, p90: Math.round(quantile(lead, 0.9) * 10) / 10 }
      : null,
    failedImports: failed,
    changeFailureRate: inWindow.length ? Math.round((failed / inWindow.length) * 1000) / 1000 : null,
    weekly: weekly.map((w) => ({ week: w.week, deployments: w.runs.size, changes: w.changes })),
  };
}

/** When each system last received an import, and how many it has had. */
export function importStats(
  L: Landscape,
): Record<string, { imported: number; lastImportAt?: string; failed: number }> {
  const out: Record<string, { imported: number; lastImportAt?: string; failed: number }> = {};
  for (const s of L.systems) out[s.sid] = { imported: 0, failed: 0 };
  for (const t of L.transports) {
    for (const [sid, imp] of Object.entries(t.imported)) {
      const o = out[sid];
      if (!o) continue;
      o.imported++;
      if (imp.rc >= 8) o.failed++;
      if (imp.at && (!o.lastImportAt || imp.at > o.lastImportAt)) o.lastImportAt = imp.at;
    }
  }
  return out;
}
