import { describe, expect, it } from "vitest";
import {
  type Calendar,
  type ChangeWindow,
  checkStages,
  defaultStages,
  instantOf,
  windowAt,
  zoned,
} from "../src/release";

const tueThu: ChangeWindow = {
  id: "w",
  systems: ["K4P"],
  days: [2, 4],
  start: "02:00",
  durationMinutes: 120,
  timeZone: "Europe/Berlin",
};
const cal = (o: Partial<Calendar> = {}): Calendar => ({ windows: [tueThu], freezes: [], ...o });

describe("change windows", () => {
  it("finds the next window in the window's own time zone", () => {
    // Thursday 17 Dec 2026, 15:00 Berlin: the next opening is Tuesday 22 Dec, 02:00 Berlin.
    const r = windowAt(cal(), "K4P", Date.UTC(2026, 11, 17, 14, 0));
    expect(r).toEqual({
      openNow: false,
      opensAt: Date.UTC(2026, 11, 22, 1, 0),
      closesAt: Date.UTC(2026, 11, 22, 3, 0),
      freeze: undefined,
    });
  });

  it("is open inside a window, until it closes", () => {
    const r = windowAt(cal(), "K4P", Date.UTC(2026, 11, 22, 2, 30));
    expect(r).toEqual({ openNow: true, closesAt: Date.UTC(2026, 11, 22, 3, 0) });
  });

  it("leaves systems without windows open, except in a freeze", () => {
    expect(windowAt(cal(), "K4Q", Date.UTC(2026, 11, 17, 14, 0))).toEqual({ openNow: true });
    const frozen = windowAt(
      cal({
        freezes: [
          {
            id: "f",
            systems: [],
            startsAt: Date.UTC(2026, 11, 17),
            endsAt: Date.UTC(2026, 11, 19),
            reason: "Audit",
          },
        ],
      }),
      "K4Q",
      Date.UTC(2026, 11, 17, 14, 0),
    );
    expect(frozen).toEqual({
      openNow: false,
      opensAt: Date.UTC(2026, 11, 19),
      freeze: { reason: "Audit", until: Date.UTC(2026, 11, 19) },
    });
  });

  it("skips windows a freeze covers and opens a partly frozen one when the freeze ends", () => {
    const r = windowAt(
      cal({
        freezes: [
          // Covers Tuesday's window and the first hour of Thursday's.
          {
            id: "f",
            systems: ["K4P"],
            startsAt: Date.UTC(2026, 11, 21),
            endsAt: Date.UTC(2026, 11, 24, 2, 0),
            reason: "Christmas",
          },
        ],
      }),
      "K4P",
      Date.UTC(2026, 11, 18),
    );
    expect(r).toEqual({
      openNow: false,
      opensAt: Date.UTC(2026, 11, 24, 2, 0),
      closesAt: Date.UTC(2026, 11, 24, 3, 0),
      freeze: { reason: "Christmas", until: Date.UTC(2026, 11, 24, 2, 0) },
    });
  });

  it("keeps local time across daylight saving changes", () => {
    const daily = { ...tueThu, days: [0, 1, 2, 3, 4, 5, 6] };
    // Clocks go forward on Sunday 28 March 2027 at 02:00 in Berlin: 02:00 that night doesn't exist.
    const spring = windowAt(cal({ windows: [daily] }), "K4P", Date.UTC(2027, 2, 27, 12, 0));
    expect(zoned(spring.opensAt ?? 0, "Europe/Berlin")).toMatchObject({ d: 28, h: 3, min: 0 });
    // After the change, 02:00 is UTC+2.
    const after = windowAt(cal({ windows: [daily] }), "K4P", Date.UTC(2027, 2, 28, 12, 0));
    expect(after.opensAt).toBe(Date.UTC(2027, 2, 29, 0, 0));
    // Autumn: 02:30 happens twice on 31 October 2027; the first one counts.
    expect(instantOf(2027, 10, 31, 2, 30, "Europe/Berlin")).toBe(Date.UTC(2027, 9, 31, 0, 30));
  });

  it("handles a window that runs past midnight and other time zones", () => {
    const late: ChangeWindow = {
      id: "l",
      systems: [],
      days: [5],
      start: "22:00",
      durationMinutes: 240,
      timeZone: "America/New_York",
    };
    // Saturday 19 Dec, 01:00 in New York: Friday's 22:00 window is still open.
    expect(windowAt({ windows: [late], freezes: [] }, "K4P", Date.UTC(2026, 11, 19, 6, 0))).toEqual({
      openNow: true,
      closesAt: Date.UTC(2026, 11, 19, 7, 0),
    });
  });
});

describe("stage lists", () => {
  it("accepts the defaults", () => {
    expect(checkStages(defaultStages("normal", { test: "K4Q", production: "K4P" }))).toEqual([]);
    expect(checkStages(defaultStages("urgent", { test: "K4Q", production: "K4P" }))).toEqual([]);
  });

  it("refuses lists that can't run", () => {
    expect(
      checkStages([
        { id: "a", kind: "verify", system: "K4P" },
        { id: "a", kind: "approval", role: "cab", slaHours: 0, escalateTo: "admin" },
      ]),
    ).toEqual([
      "stage id a appears twice",
      "a checks K4P before any deploy to it",
      "a needs an SLA above 0 hours",
      "no stage deploys anything",
    ]);
  });
});
