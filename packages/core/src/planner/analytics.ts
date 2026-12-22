import type { LandscapeIndex } from "../model/landscape";
import type { Landscape } from "../model/types";

const DAY = 86400000;
export interface DeploymentEvent {
  system: string;
  ref: string;
  kind: string;
  status: string;
  rc: number | null;
  deployedAt: Date;
  rolledBackAt: Date | null;
}
interface Change {
  system: string;
  team: string;
  ref: string;
  at: number;
  lead: number | null;
  failed: boolean;
  restored: number | null;
}

function summarize(events: Change[], days: number) {
  const runs = new Set(events.map((e) => JSON.stringify([e.system, e.at])));
  const leads = events.flatMap((e) => (e.lead === null ? [] : [e.lead])).sort((a, b) => a - b);
  const restores = events.flatMap((e) => (e.restored === null ? [] : [e.restored]));
  const failed = events.filter((e) => e.failed).length;
  const round = (x: number) => Math.round(x * 100) / 100;
  return {
    changes: events.length,
    deployments: runs.size,
    perWeek: round((runs.size * 7) / days),
    medianHours: leads.length ? round(leads[Math.ceil(leads.length / 2) - 1] ?? 0) : null,
    failed,
    failureRate: events.length ? failed / events.length : null,
    recovered: restores.length,
    restoreHours: restores.length ? round(restores.reduce((a, b) => a + b, 0) / restores.length) : null,
  };
}

/** Half-open window. Runtime records take precedence over a mirrored baseline import.
 * A failed import recovers on the next successful import of the same change into that system.
 * A completed rollback provides its own recovery timestamp. */
export function executiveReport(L: Landscape, deployments: DeploymentEvent[], end: Date, days: number) {
  const to = end.getTime(),
    from = to - days * DAY;
  const changes = new Map(L.transports.map((t) => [t.id, t]));
  const teams = new Map<string, string>();
  for (const [team, authors] of Object.entries(L.config.teams ?? {}).sort(([a], [b]) => a.localeCompare(b)))
    for (const author of authors) if (!teams.has(author)) teams.set(author, team);
  const events: Change[] = [];
  const runtime = new Set<string>();
  function add(system: string, ref: string, at: number, failed: boolean, rollback?: number) {
    if (!(at >= from && at < to)) return;
    const t = changes.get(ref);
    const lead = (at - Date.parse(t?.exportedAt ?? "")) / 3600000;
    const reverted = rollback !== undefined && rollback >= at && rollback < to;
    events.push({
      system,
      team: teams.get(t?.author ?? "") ?? "Unassigned",
      ref,
      at,
      lead: lead >= 0 ? lead : null,
      failed: failed || reverted,
      restored: reverted ? (rollback - at) / 3600000 : null,
    });
  }
  for (const d of deployments) {
    const at = d.deployedAt.getTime();
    runtime.add(JSON.stringify([d.system, d.ref, at]));
    add(d.system, d.ref, at, d.status === "failed" || (d.rc ?? 0) >= 8, d.rolledBackAt?.getTime());
  }
  for (const t of L.transports)
    for (const [sid, imp] of Object.entries(t.imported)) {
      if (!imp.at) continue;
      const at = Date.parse(imp.at);
      if (!runtime.has(JSON.stringify([sid, t.id, at]))) add(sid, t.id, at, imp.rc >= 8);
    }
  const success = new Map<string, number>();
  const groups = new Map<string, Change[]>();
  const calendar = new Map<string, { date: string; changes: number; failed: number }[]>();
  for (const e of events.sort((a, b) => b.at - a.at)) {
    const id = JSON.stringify([e.system, e.ref]);
    const next = success.get(id);
    if (!e.failed) success.set(id, e.at);
    else if (e.restored === null && next !== undefined && next > e.at) e.restored = (next - e.at) / 3600000;
    for (const team of [null, e.team]) {
      const key = JSON.stringify([e.system, team]);
      const group = groups.get(key) ?? [];
      group.push(e);
      groups.set(key, group);
    }
  }
  const systems = [...new Set([...L.systems.map((s) => s.sid), ...events.map((e) => e.system)])].sort();
  const rows = systems.flatMap((system) => {
    const all = groups.get(JSON.stringify([system, null])) ?? [];
    const dates = Array.from({ length: Math.ceil(to / DAY) - Math.floor(from / DAY) }, (_, i) => ({
      date: new Date((Math.floor(from / DAY) + i) * DAY).toISOString().slice(0, 10),
      changes: 0,
      failed: 0,
    }));
    for (const e of all) {
      const bucket = dates[Math.floor(e.at / DAY) - Math.floor(from / DAY)];
      if (bucket) {
        bucket.changes++;
        if (e.failed) bucket.failed++;
      }
    }
    calendar.set(system, dates);
    return [null, ...[...new Set(all.map((e) => e.team))].sort()].map((team) => ({
      system,
      team,
      ...summarize(groups.get(JSON.stringify([system, team])) ?? [], days),
    }));
  });
  return {
    from: new Date(from).toISOString(),
    to: end.toISOString(),
    days,
    total: summarize(events, days),
    rows,
    calendar: Object.fromEntries(calendar),
  };
}

/** Compare only like roles across lines and QAS against production within a line.
 * Overlay successful workspace imports on copies of the shared index. Never persist customizing values. */
export function compareLandscape(
  idx: LandscapeIndex,
  deployments: DeploymentEvent[],
  project?: {
    target: string;
    maintenance: string;
    revisions: ReadonlyMap<string, number | "merged">;
  },
) {
  const L = idx.landscape;
  const systems = L.systems.filter((s) => s.role !== "SBX");
  const state = new Map(
    systems.map((s) => {
      const versions = new Map<string, number | "merged">(idx.active(s.sid));
      if (s.sid === project?.target) for (const [key, v] of project.revisions) versions.set(key, v);
      const settings = new Map<string, string>();
      for (const c of L.state[s.sid]?.customizing ?? [])
        settings.set(JSON.stringify([c.table, c.key]), JSON.stringify(Object.entries(c.values).sort()));
      return [s.sid, { versions, settings }];
    }),
  );
  for (const d of [...deployments].sort((a, b) => a.deployedAt.getTime() - b.deployedAt.getTime())) {
    if (d.kind !== "transport" || d.status !== "deployed" || d.rolledBackAt || (d.rc ?? 0) >= 8) continue;
    const t = idx.transports.get(d.ref),
      target = state.get(d.system);
    if (!t || !target) continue;
    for (const i of t.items) {
      if (i.op === "delete") target.versions.delete(i.key);
      else if (i.v !== undefined) target.versions.set(i.key, i.v);
    }
    for (const c of t.customizing)
      target.settings.set(JSON.stringify([c.table, c.key]), JSON.stringify(Object.entries(c.values).sort()));
  }
  const result = [];
  for (const a of systems)
    for (const b of systems) {
      const stage = a.line === b.line && a.role === "QAS" && b.role === "PRD";
      const peer = project?.target === b.sid ? project.maintenance === a.sid : a.role === b.role;
      if (!stage && !(a.line === "N" && b.line === "N+1" && peer)) continue;
      const left = state.get(a.sid),
        right = state.get(b.sid);
      if (!left || !right) continue;
      let onlyLeft = 0,
        onlyRight = 0,
        changed = 0,
        customizing = 0;
      const examples: string[] = [];
      for (const key of new Set([...left.versions.keys(), ...right.versions.keys()])) {
        const x = left.versions.get(key),
          y = right.versions.get(key);
        if (x === y) continue;
        if (!x) onlyRight++;
        else if (!y) onlyLeft++;
        else changed++;
        if (examples.length < 8) examples.push(key + " · " + (x ?? "absent") + " → " + (y ?? "absent"));
      }
      for (const key of new Set([...left.settings.keys(), ...right.settings.keys()]))
        if (left.settings.get(key) !== right.settings.get(key)) customizing++;
      result.push({
        left: a.sid,
        right: b.sid,
        axis: stage ? "QAS vs PRD" : "N vs N+1",
        onlyLeft,
        onlyRight,
        changed,
        customizing,
        examples,
        total: onlyLeft + onlyRight + changed + customizing,
      });
    }
  return result;
}
