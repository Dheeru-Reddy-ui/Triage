/** The engine's sense of time: timers, retries and what a workflow sees as now. */
export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

/**
 * Time that moves only when a test moves it, so a test can skip to 02:00 and see the import that
 * waits for it run, the way Temporal's time-skipping test environment does.
 */
export class TestClock implements Clock {
  constructor(private t: number) {}
  now(): number {
    return this.t;
  }
  set(t: number | Date): void {
    const v = typeof t === "number" ? t : t.getTime();
    if (v < this.t) throw new Error("a test clock only moves forward");
    this.t = v;
  }
  advance(ms: number): void {
    this.set(this.t + ms);
  }
}
