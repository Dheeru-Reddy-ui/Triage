/**
 * Change windows and freezes (plan P8): when a system may take imports. A window repeats on some
 * weekdays at a local time in its own time zone ("Tuesdays and Thursdays, 02:00 to 04:00,
 * Europe/Berlin"); a freeze blocks every window it overlaps. A system with no windows takes imports
 * at any time outside a freeze.
 */
import type { WindowResult } from "./types";

export interface ChangeWindow {
  id: string;
  /** Systems it applies to; empty means all. */
  systems: string[];
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
  /** Local start, "HH:MM". */
  start: string;
  durationMinutes: number;
  timeZone: string;
}

export interface Freeze {
  id: string;
  systems: string[];
  startsAt: number;
  endsAt: number;
  reason: string;
}

export interface Calendar {
  windows: ChangeWindow[];
  freezes: Freeze[];
}

const formats = new Map<string, Intl.DateTimeFormat>();
function format(timeZone: string): Intl.DateTimeFormat {
  let f = formats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(timeZone, f);
  }
  return f;
}

/**
 * The freeze holding `system` at `now`, if one does, with the end of the last freeze that touches it.
 */
export function freezeAt(
  cal: Calendar,
  system: string,
  now: number,
): { reason: string; until: number } | undefined {
  const holding = (t: number) =>
    cal.freezes.find(
      (f) => (f.systems.length === 0 || f.systems.includes(system)) && f.startsAt <= t && t < f.endsAt,
    );
  const f = holding(now);
  if (!f) return undefined;
  let until = f.endsAt;
  for (let g = holding(until); g; g = holding(until)) until = g.endsAt;
  return { reason: f.reason, until };
}

/** Local calendar fields of an instant in a time zone. */
export function zoned(
  t: number,
  timeZone: string,
): { y: number; m: number; d: number; h: number; min: number; s: number } {
  const p: Record<string, number> = {};
  for (const part of format(timeZone).formatToParts(t))
    if (part.type !== "literal") p[part.type] = Number(part.value);
  return {
    y: p.year ?? 0,
    m: p.month ?? 1,
    d: p.day ?? 1,
    h: p.hour ?? 0,
    min: p.minute ?? 0,
    s: p.second ?? 0,
  };
}

function offset(t: number, timeZone: string): number {
  const z = zoned(t, timeZone);
  return Date.UTC(z.y, z.m - 1, z.d, z.h, z.min, z.s) - Math.floor(t / 1000) * 1000;
}

/**
 * The instant of a local wall time. A time the clocks skip (the spring change) maps to the same
 * distance after the jump; a time that happens twice (autumn) maps to the first.
 */
export function instantOf(y: number, m: number, d: number, h: number, min: number, timeZone: string): number {
  const wall = Date.UTC(y, m - 1, d, h, min);
  const o1 = offset(wall - 12 * 3_600_000, timeZone);
  const o2 = offset(wall + 12 * 3_600_000, timeZone);
  // Before and after any change that day: try the earlier offset first.
  for (const o of o1 > o2 ? [o1, o2] : [o2, o1]) {
    const t = wall - o;
    if (offset(t, timeZone) === o) return t;
  }
  return wall - Math.min(o1, o2);
}

const parseStart = (s: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) throw new Error(`window start ${s} is not HH:MM`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`window start ${s} is not a time of day`);
  return { h, min };
};

const applies = (systems: string[], system: string) => systems.length === 0 || systems.includes(system);

/** Occurrences of the windows for `system` that end after `after`, in order, for `days` days. */
export function occurrences(
  windows: ChangeWindow[],
  system: string,
  after: number,
  days = 60,
): Array<{ window: ChangeWindow; start: number; end: number }> {
  const out: Array<{ window: ChangeWindow; start: number; end: number }> = [];
  for (const w of windows) {
    if (!applies(w.systems, system)) continue;
    const { h, min } = parseStart(w.start);
    // Start a day early: a window that opened yesterday evening may still be open.
    const first = zoned(after - 86_400_000, w.timeZone);
    for (let i = 0; i <= days + 1; i++) {
      const day = new Date(Date.UTC(first.y, first.m - 1, first.d + i));
      if (!w.days.includes(day.getUTCDay())) continue;
      const start = instantOf(
        day.getUTCFullYear(),
        day.getUTCMonth() + 1,
        day.getUTCDate(),
        h,
        min,
        w.timeZone,
      );
      const end = start + w.durationMinutes * 60_000;
      if (end > after) out.push({ window: w, start, end });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Whether `system` may take imports at `now`, and if not, when it next may. Freezes win over windows:
 * a window that a freeze overlaps opens, if at all, when the freeze ends.
 */
export function windowAt(cal: Calendar, system: string, now: number): WindowResult {
  const freezes = cal.freezes
    .filter((f) => applies(f.systems, system) && f.endsAt > now)
    .sort((a, b) => a.startsAt - b.startsAt);
  const frozenAt = (t: number) => freezes.find((f) => f.startsAt <= t && t < f.endsAt);
  const windows = cal.windows.filter((w) => applies(w.systems, system));

  if (windows.length === 0) {
    const f = frozenAt(now);
    if (!f) return { openNow: true };
    // The end of the last freeze that touches this one.
    let until = f.endsAt;
    for (let g = frozenAt(until); g; g = frozenAt(until)) until = g.endsAt;
    return { openNow: false, opensAt: until, freeze: { reason: f.reason, until } };
  }

  let held: Freeze | undefined;
  for (const o of occurrences(windows, system, now)) {
    let start = Math.max(o.start, now);
    for (let f = frozenAt(start); f && start < o.end; f = frozenAt(start)) {
      held ??= f;
      start = f.endsAt;
    }
    if (start >= o.end) continue;
    if (start <= now) return { openNow: true, closesAt: o.end };
    return {
      openNow: false,
      opensAt: start,
      closesAt: o.end,
      freeze: held ? { reason: held.reason, until: held.endsAt } : undefined,
    };
  }
  return { openNow: false, freeze: held ? { reason: held.reason, until: held.endsAt } : undefined };
}
