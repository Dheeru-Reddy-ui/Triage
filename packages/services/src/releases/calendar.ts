/** The workspace's change calendar (plan P8): its windows and freezes, as the workflow reads and people edit them. */
import { appendAudit, type Db, schema, type Tx, withWorkspace } from "@triage/db";
import type { Calendar, ChangeWindow } from "@triage/workflows/release";
import { asc, eq, gt } from "drizzle-orm";
import { ServiceError } from "../errors";

/**
 * Until a workspace books its own windows, production takes imports every night from 02:00 to 04:00
 * Berlin time, the sample company's slot; other systems at any time.
 */
export const DEFAULT_WINDOWS: ChangeWindow[] = [
  {
    id: "default-nightly",
    systems: ["K4P"],
    days: [0, 1, 2, 3, 4, 5, 6],
    start: "02:00",
    durationMinutes: 120,
    timeZone: "Europe/Berlin",
  },
];

export async function calendarOf(
  tx: Tx,
  workspaceId: string,
  now: number,
): Promise<Calendar & { defaults: boolean }> {
  const windows = await tx
    .select()
    .from(schema.changeWindows)
    .where(eq(schema.changeWindows.workspaceId, workspaceId));
  const freezes = await tx
    .select()
    .from(schema.freezes)
    .where(gt(schema.freezes.endsAt, new Date(now)));
  return {
    defaults: windows.length === 0,
    windows: windows.length
      ? windows.map((w) => ({
          id: w.id,
          systems: w.systems,
          days: w.days,
          start: w.start,
          durationMinutes: w.durationMinutes,
          timeZone: w.timeZone,
        }))
      : DEFAULT_WINDOWS,
    freezes: freezes
      .filter((f) => f.workspaceId === workspaceId)
      .map((f) => ({
        id: f.id,
        systems: f.systems,
        startsAt: f.startsAt.getTime(),
        endsAt: f.endsAt.getTime(),
        reason: f.reason,
      })),
  };
}

export interface CalendarView {
  /** True while the workspace runs on the default nightly window. */
  defaults: boolean;
  windows: Array<ChangeWindow & { name: string; createdBy: string | null }>;
  freezes: Array<{
    id: string;
    systems: string[];
    startsAt: string;
    endsAt: string;
    reason: string;
    createdBy: string | null;
  }>;
}

export async function listCalendar(db: Db, workspaceId: string, now: number): Promise<CalendarView> {
  return withWorkspace(db, workspaceId, async (tx) => {
    const windows = await tx.select().from(schema.changeWindows).orderBy(asc(schema.changeWindows.createdAt));
    const freezes = await tx
      .select()
      .from(schema.freezes)
      .where(gt(schema.freezes.endsAt, new Date(now)))
      .orderBy(asc(schema.freezes.startsAt));
    return {
      defaults: windows.length === 0,
      windows: windows.length
        ? windows.map((w) => ({
            id: w.id,
            name: w.name,
            systems: w.systems,
            days: w.days,
            start: w.start,
            durationMinutes: w.durationMinutes,
            timeZone: w.timeZone,
            createdBy: w.createdByName,
          }))
        : DEFAULT_WINDOWS.map((w) => ({
            ...w,
            name: "Nightly production window (default)",
            createdBy: null,
          })),
      freezes: freezes.map((f) => ({
        id: f.id,
        systems: f.systems,
        startsAt: f.startsAt.toISOString(),
        endsAt: f.endsAt.toISOString(),
        reason: f.reason,
        createdBy: f.createdByName,
      })),
    };
  });
}

/** What the calendar functions need: the database, the systems that exist, and who to tell. */
export interface CalendarContext {
  db: Db;
  systems: () => string[];
  /** Tells the releases waiting for a window to look again. */
  changed?: ((workspaceId: string) => Promise<void>) | undefined;
  now?: (() => number) | undefined;
}

export interface CalendarActor {
  type: "user" | "token" | "demo";
  id: string;
  name: string;
}

function checkSystems(c: CalendarContext, systems: string[]): string[] {
  const known = new Set(c.systems());
  const unknown = systems.filter((s) => !known.has(s));
  if (unknown.length) throw new ServiceError(400, `no system ${unknown.join(", ")}`, "bad_request");
  return [...new Set(systems)];
}

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function addWindow(
  c: CalendarContext,
  workspaceId: string,
  actor: CalendarActor,
  w: {
    name?: string | undefined;
    systems: string[];
    days: number[];
    start: string;
    durationMinutes: number;
    timeZone: string;
  },
): Promise<{ id: string }> {
  const systems = checkSystems(c, w.systems);
  const days = [...new Set(w.days)].sort();
  if (days.length === 0 || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))
    throw new ServiceError(400, "days are 0 (Sunday) to 6 (Saturday), at least one", "bad_request");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(w.start))
    throw new ServiceError(400, "start is a time of day, HH:MM", "bad_request");
  if (!Number.isInteger(w.durationMinutes) || w.durationMinutes < 15 || w.durationMinutes > 1440)
    throw new ServiceError(400, "a window lasts 15 minutes to 24 hours", "bad_request");
  if (!validTimeZone(w.timeZone))
    throw new ServiceError(400, `unknown time zone ${w.timeZone}`, "bad_request");
  const name = (w.name ?? "").trim() || `${systems.join(", ") || "All systems"} at ${w.start}`;
  if (name.length > 80)
    throw new ServiceError(400, "name the window in at most 80 characters", "bad_request");
  const id = await withWorkspace(c.db, workspaceId, async (tx) => {
    const [row] = await tx
      .insert(schema.changeWindows)
      .values({
        workspaceId,
        name,
        systems,
        days,
        start: w.start,
        durationMinutes: w.durationMinutes,
        timeZone: w.timeZone,
        createdBy: actor.id,
        createdByName: actor.name,
      })
      .returning({ id: schema.changeWindows.id });
    if (!row) throw new Error("window insert returned nothing");
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "calendar.window_added",
      subjectType: "change_window",
      subjectId: row.id,
      data: { name, systems, days, start: w.start, durationMinutes: w.durationMinutes, timeZone: w.timeZone },
    });
    return row.id;
  });
  await c.changed?.(workspaceId);
  return { id };
}

export async function addFreeze(
  c: CalendarContext,
  workspaceId: string,
  actor: CalendarActor,
  f: { systems: string[]; startsAt: string; endsAt: string; reason: string },
): Promise<{ id: string }> {
  const systems = checkSystems(c, f.systems);
  const startsAt = new Date(f.startsAt);
  const endsAt = new Date(f.endsAt);
  const now = c.now?.() ?? Date.now();
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()))
    throw new ServiceError(400, "startsAt and endsAt are ISO 8601 times", "bad_request");
  if (endsAt <= startsAt) throw new ServiceError(400, "a freeze ends after it starts", "bad_request");
  if (endsAt.getTime() <= now) throw new ServiceError(400, "this freeze is already over", "bad_request");
  if (endsAt.getTime() - startsAt.getTime() > 120 * 86_400_000)
    throw new ServiceError(400, "a freeze lasts at most 120 days", "bad_request");
  const reason = f.reason.trim();
  if (reason.length < 3 || reason.length > 200)
    throw new ServiceError(400, "give the freeze a reason, 3 to 200 characters", "bad_request");
  const id = await withWorkspace(c.db, workspaceId, async (tx) => {
    const [row] = await tx
      .insert(schema.freezes)
      .values({
        workspaceId,
        systems,
        startsAt,
        endsAt,
        reason,
        createdBy: actor.id,
        createdByName: actor.name,
      })
      .returning({ id: schema.freezes.id });
    if (!row) throw new Error("freeze insert returned nothing");
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: "calendar.freeze_added",
      subjectType: "freeze",
      subjectId: row.id,
      data: { systems, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), reason },
    });
    return row.id;
  });
  await c.changed?.(workspaceId);
  return { id };
}

export async function removeCalendarEntry(
  c: CalendarContext,
  workspaceId: string,
  actor: CalendarActor,
  kind: "window" | "freeze",
  id: string,
): Promise<void> {
  const table = kind === "window" ? schema.changeWindows : schema.freezes;
  await withWorkspace(c.db, workspaceId, async (tx) => {
    const gone = await tx.delete(table).where(eq(table.id, id)).returning({ id: table.id });
    if (gone.length === 0) throw new ServiceError(404, `no such ${kind}`, "not_found");
    await appendAudit(tx, workspaceId, {
      actorType: actor.type,
      actorId: actor.id,
      actorName: actor.name,
      action: `calendar.${kind}_removed`,
      subjectType: kind === "window" ? "change_window" : "freeze",
      subjectId: id,
    });
  });
  await c.changed?.(workspaceId);
}
