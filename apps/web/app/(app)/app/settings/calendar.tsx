"use client";

import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input } from "@triage/ui";
import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { LocalTime } from "@/components/local-time";
import { api } from "@/lib/client-api";
import type { CalendarView } from "@/lib/types";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const end = (start: string, minutes: number) => {
  const [h, m] = start.split(":").map(Number) as [number, number];
  const t = (h * 60 + m + minutes) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};
const systemsOf = (raw: FormDataEntryValue | null) =>
  String(raw ?? "")
    .split(/[\s,]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

/**
 * The change calendar (plan P8): when each system takes imports, and the freezes that stop them. A
 * release waiting for its window looks again whenever this changes.
 */
export function CalendarSection({ calendar, canEdit }: { calendar: CalendarView; canEdit: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [zone, setZone] = useState("UTC");
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);

  const run = async (fn: () => Promise<unknown>, form?: HTMLFormElement) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      form?.reset();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  };

  const addWindow = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(
      () =>
        api("/calendar/windows", {
          method: "POST",
          body: {
            name: String(f.get("name") ?? "").trim() || undefined,
            systems: systemsOf(f.get("systems")),
            days: DAYS.map((_, i) => i).filter((i) => f.get(`day${i}`) === "on"),
            start: String(f.get("start") ?? ""),
            durationMinutes: Number(f.get("duration")),
            timeZone: String(f.get("zone") ?? "").trim(),
          },
        }),
      form,
    );
  };
  const addFreeze = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const iso = (k: string) => {
      const v = String(f.get(k) ?? "");
      return v ? new Date(v).toISOString() : "";
    };
    void run(
      () =>
        api("/calendar/freezes", {
          method: "POST",
          body: {
            systems: systemsOf(f.get("systems")),
            startsAt: iso("from"),
            endsAt: iso("until"),
            reason: String(f.get("reason") ?? "").trim(),
          },
        }),
      form,
    );
  };
  const remove = (kind: "windows" | "freezes", id: string) =>
    void run(() => api(`/calendar/${kind}/${id}`, { method: "DELETE" }));

  return (
    <Card id="calendar">
      <CardHeader>
        <CardTitle as="h2">Change calendar</CardTitle>
        <CardDescription>
          When systems take imports. A release waits for the next window of each system it deploys to, unless
          someone deploys it now with a reason; a freeze holds every window it covers.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6 text-sm">
        <section aria-labelledby="windows-title" className="flex flex-col gap-2">
          <h3 id="windows-title" className="font-semibold">
            Windows
          </h3>
          {calendar.defaults ? (
            <p className="text-ink-muted">
              None booked, so the default below applies. Booking a window replaces it.
            </p>
          ) : null}
          <ul className="flex flex-col divide-y divide-border">
            {calendar.windows.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{w.name}</span>
                  <span className="text-xs text-ink-muted">
                    {w.systems.length ? w.systems.join(", ") : "All systems"} ·{" "}
                    {w.days.length === 7 ? "every day" : w.days.map((d) => DAYS[d]).join(", ")} · {w.start}–
                    {end(w.start, w.durationMinutes)} {w.timeZone}
                    {w.createdBy ? ` · booked by ${w.createdBy}` : ""}
                  </span>
                </span>
                {canEdit && !calendar.defaults ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => remove("windows", w.id)}>
                    <Trash2 aria-hidden="true" />
                    <span className="sr-only">Remove {w.name}</span>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {canEdit ? (
            <form onSubmit={addWindow} className="flex flex-col gap-3 rounded-md border border-border p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Name (optional)">{(p) => <Input {...p} name="name" maxLength={80} />}</Field>
                <Field label="Systems" hint="Comma-separated; empty for all">
                  {(p) => <Input {...p} name="systems" placeholder="K4P" />}
                </Field>
              </div>
              <fieldset className="flex flex-wrap gap-3">
                <legend className="mb-1 text-xs font-medium">Days</legend>
                {DAYS.map((d, i) => (
                  <label key={d} className="flex min-h-6 items-center gap-1">
                    <input
                      type="checkbox"
                      name={`day${i}`}
                      defaultChecked={i >= 1 && i <= 5}
                      className="size-4"
                    />
                    {d}
                  </label>
                ))}
              </fieldset>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Starts">
                  {(p) => <Input {...p} name="start" type="time" defaultValue="02:00" required />}
                </Field>
                <Field label="Minutes">
                  {(p) => (
                    <Input
                      {...p}
                      name="duration"
                      type="number"
                      min={15}
                      max={1440}
                      defaultValue={120}
                      required
                    />
                  )}
                </Field>
                <Field label="Time zone">
                  {(p) => <Input {...p} name="zone" key={zone} defaultValue={zone} required />}
                </Field>
              </div>
              <Button size="sm" type="submit" className="self-start" disabled={busy}>
                Book the window
              </Button>
            </form>
          ) : null}
        </section>

        <section aria-labelledby="freezes-title" className="flex flex-col gap-2">
          <h3 id="freezes-title" className="font-semibold">
            Freezes
          </h3>
          {calendar.freezes.length === 0 ? <p className="text-ink-muted">No freeze coming up.</p> : null}
          <ul className="flex flex-col divide-y divide-border">
            {calendar.freezes.map((z) => (
              <li key={z.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{z.reason}</span>
                  <span className="text-xs text-ink-muted">
                    {z.systems.length ? z.systems.join(", ") : "All systems"} · <LocalTime iso={z.startsAt} />{" "}
                    to <LocalTime iso={z.endsAt} />
                    {z.createdBy ? ` · booked by ${z.createdBy}` : ""}
                  </span>
                </span>
                {canEdit ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => remove("freezes", z.id)}>
                    <Trash2 aria-hidden="true" />
                    <span className="sr-only">Remove the freeze “{z.reason}”</span>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {canEdit ? (
            <form onSubmit={addFreeze} className="flex flex-col gap-3 rounded-md border border-border p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="From">
                  {(p) => <Input {...p} name="from" type="datetime-local" required />}
                </Field>
                <Field label="Until">
                  {(p) => <Input {...p} name="until" type="datetime-local" required />}
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Reason">
                  {(p) => <Input {...p} name="reason" minLength={3} maxLength={200} required />}
                </Field>
                <Field label="Systems" hint="Comma-separated; empty for all">
                  {(p) => <Input {...p} name="systems" placeholder="K4P" />}
                </Field>
              </div>
              <Button size="sm" type="submit" className="self-start" disabled={busy}>
                Book the freeze
              </Button>
            </form>
          ) : null}
        </section>
        <FormError message={error} />
      </CardContent>
    </Card>
  );
}
