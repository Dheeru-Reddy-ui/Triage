import { describe, expect, it } from "vitest";
import { ActivityFailure, NonRetryableError, type WorkflowContext } from "../src/context";
import { Engine, MemoryStore, RunClosed, TestClock } from "../src/engine";

const ws = "00000000-0000-4000-8000-000000000001";
const ref = (id: string) => ({ workspaceId: ws, id });
const T0 = Date.UTC(2026, 11, 17, 14, 0);

function engine(o: {
  workflows: Record<string, (ctx: WorkflowContext, input: never) => Promise<unknown>>;
  activities?: Record<
    string,
    (input: never, info: { key: string; attempt: number; now: number }) => Promise<unknown>
  >;
  store?: MemoryStore;
  clock?: TestClock;
  owner?: string;
  leaseMs?: number;
}) {
  const store = o.store ?? new MemoryStore();
  const clock = o.clock ?? new TestClock(T0);
  return {
    store,
    clock,
    engine: new Engine({
      store,
      clock,
      workflows: o.workflows as never,
      activities: (o.activities ?? {}) as never,
      owner: o.owner,
      leaseMs: o.leaseMs,
    }),
  };
}

describe("the engine", () => {
  it("runs activities in order, each once, and records the result", async () => {
    const calls: string[] = [];
    const { engine: e } = engine({
      workflows: {
        two: async (ctx, input: { n: number }) => {
          const a = await ctx.activity<number>("double", input.n);
          const b = await ctx.activity<number>("double", a);
          return { b };
        },
      },
      activities: {
        double: async (n: number) => {
          calls.push(`double ${n}`);
          return n * 2;
        },
      },
    });
    await e.start(ref("r1"), "two", { n: 3 });
    await e.runUntilIdle();
    const run = await e.get(ref("r1"));
    expect(run?.status).toBe("completed");
    expect(run?.result).toEqual({ b: 12 });
    expect(calls).toEqual(["double 3", "double 6"]);
    // Starting the same id again is a no-op.
    expect(await e.start(ref("r1"), "two", { n: 3 })).toBe(false);
  });

  it("waits for a durable timer until the clock reaches it", async () => {
    const { engine: e, clock } = engine({
      workflows: {
        nap: async (ctx) => {
          await ctx.sleepUntil(ctx.now() + 3_600_000);
          return ctx.now();
        },
      },
    });
    await e.start(ref("r2"), "nap", {});
    await e.runUntilIdle();
    expect((await e.get(ref("r2")))?.status).toBe("running");
    clock.advance(3_599_000);
    await e.runUntilIdle();
    expect((await e.get(ref("r2")))?.status).toBe("running");
    clock.advance(1_000);
    await e.runUntilIdle();
    const run = await e.get(ref("r2"));
    expect(run?.status).toBe("completed");
    expect(run?.result).toBe(T0 + 3_600_000);
  });

  it("delivers signals in order, holding early ones until a handler exists", async () => {
    const { engine: e, clock } = engine({
      workflows: {
        approvals: async (ctx) => {
          await ctx.activity("noop", null);
          const got: string[] = [];
          ctx.onSignal<string>("approve", (who) => got.push(who));
          const ok = await ctx.waitUntil(() => got.length >= 2, ctx.now() + 60_000);
          const late = await ctx.waitUntil(() => got.length >= 3, ctx.now() + 60_000);
          return { ok, late, got };
        },
      },
      activities: { noop: async () => null },
    });
    await e.start(ref("r3"), "approvals", {});
    // Sent before the workflow has registered its handler.
    await e.signal(ref("r3"), "approve", "sara");
    await e.runUntilIdle();
    await e.signal(ref("r3"), "approve", "arjun");
    await e.runUntilIdle();
    clock.advance(60_000);
    await e.runUntilIdle();
    const run = await e.get(ref("r3"));
    expect(run?.result).toEqual({ ok: true, late: false, got: ["sara", "arjun"] });
    await expect(e.signal(ref("r3"), "approve", "x")).rejects.toBeInstanceOf(RunClosed);
  });

  it("fans out to child workflows and waits for all of them", async () => {
    const { engine: e } = engine({
      workflows: {
        parent: async (ctx, input: { ids: string[] }) => {
          const results = await Promise.all(
            input.ids.map((id) => ctx.child<string>("child", `${ctx.runId}:${id}`, id)),
          );
          return results;
        },
        child: async (ctx, id: string) => ctx.activity<string>("review", id),
      },
      activities: { review: async (id: string) => `${id}: PASS` },
    });
    await e.start(ref("p"), "parent", { ids: ["a", "b", "c"] });
    await e.runUntilIdle();
    const run = await e.get(ref("p"));
    expect(run?.status).toBe("completed");
    expect(run?.result).toEqual(["a: PASS", "b: PASS", "c: PASS"]);
    expect((await e.get(ref("p:b")))?.status).toBe("completed");
  });

  it("retries a failing activity with backoff, then hands the failure to the workflow", async () => {
    const attempts: number[] = [];
    const { engine: e, clock } = engine({
      workflows: {
        saga: async (ctx) => {
          const done: string[] = [];
          try {
            done.push(await ctx.activity<string>("step", "one"));
            done.push(await ctx.activity<string>("step", "two", { maxAttempts: 3, backoffMs: 10_000 }));
          } catch (err) {
            if (!(err instanceof ActivityFailure)) throw err;
            for (const d of done.reverse()) await ctx.activity("undo", d);
            return { rolledBack: done, reason: err.failure.message };
          }
          return { done };
        },
      },
      activities: {
        step: async (s: string, info) => {
          if (s === "two") {
            attempts.push(info.attempt);
            throw new Error("import RC 8");
          }
          return s;
        },
        undo: async (s: string) => `undid ${s}`,
      },
    });
    await e.start(ref("s"), "saga", {});
    await e.runUntilIdle();
    expect(attempts).toEqual([1]);
    clock.advance(10_000);
    await e.runUntilIdle();
    expect(attempts).toEqual([1, 2]);
    clock.advance(20_000);
    await e.runUntilIdle();
    expect(attempts).toEqual([1, 2, 3]);
    expect((await e.get(ref("s")))?.result).toEqual({ rolledBack: ["one"], reason: "import RC 8" });
  });

  it("does not retry an error that says retrying can't help", async () => {
    let n = 0;
    const { engine: e } = engine({
      workflows: {
        once: async (ctx) => {
          try {
            await ctx.activity("refuse", null);
          } catch (err) {
            return (err as ActivityFailure).failure.message;
          }
        },
      },
      activities: {
        refuse: async () => {
          n++;
          throw new NonRetryableError("transport K4DK900231 does not exist");
        },
      },
    });
    await e.start(ref("n"), "once", {});
    await e.runUntilIdle();
    expect(n).toBe(1);
    expect((await e.get(ref("n")))?.result).toBe("transport K4DK900231 does not exist");
  });

  it("finishes a run after its worker stops mid-activity, with the same idempotency key", async () => {
    const store = new MemoryStore();
    const clock = new TestClock(T0);
    const keys: Array<{ key: string; attempt: number }> = [];
    const workflows = {
      deploy: async (ctx: WorkflowContext) =>
        ctx.activity<string>("deploy", "K4DK900231", { key: "rel-1:K4P:K4DK900231", timeoutMs: 200 }),
    };
    // The first worker dies inside the activity: from then on none of its calls reach the store,
    // so it neither records an outcome nor renews its lease.
    let dead = false;
    const deadStore = new Proxy(store, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (typeof v !== "function") return v;
        return (...args: unknown[]) => (dead ? new Promise(() => {}) : v.apply(target, args));
      },
    });
    const first = new Engine({
      store: deadStore,
      clock,
      owner: "first",
      leaseMs: 50,
      workflows,
      activities: {
        deploy: (_: string, info) => {
          keys.push({ key: info.key, attempt: info.attempt });
          dead = true;
          return new Promise(() => {});
        },
      },
    });
    await first.start(ref("d"), "deploy", {});
    void first.step(ref("d"));
    await new Promise((r) => setTimeout(r, 120));
    const second = new Engine({
      store,
      clock,
      owner: "second",
      workflows,
      activities: {
        deploy: async (_: string, info) => {
          keys.push({ key: info.key, attempt: info.attempt });
          return "RC 4";
        },
      },
    });
    await second.runUntilIdle();
    expect((await second.get(ref("d")))?.result).toBe("RC 4");
    expect(keys).toEqual([
      { key: "rel-1:K4P:K4DK900231", attempt: 1 },
      { key: "rel-1:K4P:K4DK900231", attempt: 2 },
    ]);
  });

  it("stops a run whose code no longer matches its history", async () => {
    const store = new MemoryStore();
    const clock = new TestClock(T0);
    let version = 1;
    const e = new Engine({
      store,
      clock,
      workflows: {
        changing: async (ctx) => {
          await ctx.activity(version === 1 ? "validate" : "plan", null);
          await ctx.sleepUntil(ctx.now() + 1000);
          return "done";
        },
      },
      activities: { validate: async () => null, plan: async () => null },
    });
    await e.start(ref("c"), "changing", {});
    await e.runUntilIdle();
    version = 2;
    clock.advance(1000);
    await e.runUntilIdle();
    const run = await e.get(ref("c"));
    expect(run?.status).toBe("stuck");
    expect(run?.error?.message).toMatch(/history has activity validate #1/);
  });

  it("gives the same ids and times on every replay", async () => {
    const seen: string[] = [];
    const { engine: e, clock } = engine({
      workflows: {
        ids: async (ctx) => {
          const id = ctx.uuid();
          seen.push(id);
          await ctx.sleepUntil(ctx.now() + 1000);
          return { id, at: ctx.now() };
        },
      },
    });
    await e.start(ref("u"), "ids", {});
    await e.runUntilIdle();
    clock.advance(5000);
    await e.runUntilIdle();
    const run = await e.get(ref("u"));
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(run?.result).toEqual({ id: seen[0], at: T0 + 5000 });
  });
});
