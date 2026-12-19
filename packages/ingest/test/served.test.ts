import type { Landscape } from "@triage/core";
import { describe, expect, it } from "vitest";
import { landscapeSource } from "../src/served";

/** The landscape source (P7): one index, each system's code loaded once, and a way to ask if it has. */

// These tests never index the landscape.
const demoLandscape = () => ({}) as Landscape;

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("landscapeSource", () => {
  it("says a system's code is ready once its load finished, and loads it once", async () => {
    const loads: Record<string, ReturnType<typeof deferred>> = {};
    const calls: string[] = [];
    const land = landscapeSource({
      landscape: demoLandscape,
      prepare: (sid) => {
        calls.push(sid);
        loads[sid] ??= deferred();
        return loads[sid].promise;
      },
    });
    // Asking starts the load, and answers once the time is up.
    expect(await land.readyWithin("K4P", 20)).toBe(false);
    expect(calls).toEqual(["K4P"]);
    expect(await land.readyWithin("K4P", 20)).toBe(false);
    const waiting = land.prepare("K4P");
    expect(calls).toEqual(["K4P"]);
    loads.K4P?.resolve();
    await waiting;
    // Loaded: true at once, however long the caller would wait.
    const started = Date.now();
    expect(await land.readyWithin("K4P", 60_000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
    // A load that finishes within the wait counts.
    const k4q = land.readyWithin("K4Q", 5_000);
    loads.K4Q?.resolve();
    expect(await k4q).toBe(true);
    expect(calls).toEqual(["K4P", "K4Q"]);
  });

  it("tries a failed load again on the next ask", async () => {
    let tries = 0;
    let fail = true;
    const land = landscapeSource({
      landscape: demoLandscape,
      prepare: async () => {
        tries++;
        if (fail) throw new Error("git is away");
      },
    });
    expect(await land.readyWithin("K4P", 1000)).toBe(false);
    fail = false;
    expect(await land.readyWithin("K4P", 1000)).toBe(true);
    expect(tries).toBe(2);
  });

  it("has nothing to wait for when the landscape carries its code", async () => {
    const land = landscapeSource({ landscape: demoLandscape });
    expect(await land.readyWithin("K4P", 0)).toBe(true);
  });
});
