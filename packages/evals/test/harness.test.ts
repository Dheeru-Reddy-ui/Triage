import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AiCaseRecord, aiMetrics } from "../src/harness/ai-eval";
import { Cassette, CassetteMiss } from "../src/harness/cassette";
import { calibrate, type JudgeItem, sampleItems } from "../src/harness/judge";
import { runResumable } from "../src/harness/resumable";
import { pinned } from "../src/harness/runners";
import { cohenKappa } from "../src/run/stats";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "triage-harness-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("cohenKappa", () => {
  it("is 1 for perfect agreement and 0 for agreement at chance", () => {
    expect(cohenKappa([true, false, true, false], [true, false, true, false])).toBe(1);
    // Rater B says yes to everything: agreement equals what chance predicts.
    expect(cohenKappa([true, false, true, false], [true, true, true, true])).toBe(0);
  });

  it("matches a worked example", () => {
    // 20 yes/yes, 5 yes/no, 10 no/yes, 15 no/no: po = 0.7, pe = 0.5, kappa = 0.4.
    const a = [...Array(25).fill(true), ...Array(25).fill(false)];
    const b = [
      ...Array(20).fill(true),
      ...Array(5).fill(false),
      ...Array(10).fill(true),
      ...Array(15).fill(false),
    ];
    expect(cohenKappa(a, b)).toBeCloseTo(0.4, 10);
  });

  it("refuses raters of different lengths", () => {
    expect(() => cohenKappa([true], [true, false])).toThrow(/same items/);
  });
});

describe("cassette", () => {
  const body = (model: string, text: string) =>
    JSON.stringify({ model, messages: [{ role: "user", content: text }] });
  const upstream = (answers: string[]) => {
    let i = 0;
    const seen: Array<{ url: string; auth: string | null }> = [];
    const f: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
      return new Response(JSON.stringify({ answer: answers[i++] }), {
        headers: { "content-type": "application/json" },
      });
    };
    return { f, seen };
  };

  it("replays what it recorded, without calling out, and never stores headers", async () => {
    const path = join(dir, "c.jsonl");
    const up = upstream(["one", "two"]);
    const rec = new Cassette(path, "record", up.f);
    const init = (text: string) => ({
      method: "POST",
      headers: { authorization: "Bearer test-nvidia-key-0000" },
      body: body("m", text),
    });
    expect(await (await rec.fetch("https://api.example/v1/chat/completions?x=1", init("a"))).json()).toEqual({
      answer: "one",
    });
    expect(await (await rec.fetch("https://api.example/v1/chat/completions", init("b"))).json()).toEqual({
      answer: "two",
    });
    rec.save();
    const stored = readFileSync(path, "utf8");
    expect(stored).not.toContain("test-nvidia-key-0000");
    expect(stored).not.toContain("x=1");

    const play = new Cassette(path, "replay", async () => {
      throw new Error("replay must not call out");
    });
    expect(await (await play.fetch("https://api.example/v1/chat/completions", init("b"))).json()).toEqual({
      answer: "two",
    });
    expect(await (await play.fetch("https://api.example/v1/chat/completions", init("a"))).json()).toEqual({
      answer: "one",
    });
    await expect(play.fetch("https://api.example/v1/chat/completions", init("c"))).rejects.toBeInstanceOf(
      CassetteMiss,
    );
    expect(play.stats).toEqual({ hits: 2, misses: 1, recorded: 0 });
  });

  it("keys on the request, not on key order or a local mock's port", async () => {
    expect(Cassette.keyOf("http://127.0.0.1:5101/standin/v1/chat", '{"a":1,"b":2}')).toBe(
      Cassette.keyOf("http://localhost:6202/standin/v1/chat", '{"b":2,"a":1}'),
    );
    expect(Cassette.keyOf("https://a.example/v1/chat", "{}")).not.toBe(
      Cassette.keyOf("https://b.example/v1/chat", "{}"),
    );
  });

  it("answers the n-th identical request with the n-th recorded response", async () => {
    const path = join(dir, "c.jsonl");
    const rec = new Cassette(path, "record", upstream(["first", "second"]).f);
    const init = { method: "POST", body: body("m", "same") };
    await rec.fetch("https://api.example/v1/chat", init);
    await rec.fetch("https://api.example/v1/chat", init);
    rec.save();
    const play = new Cassette(path, "replay");
    expect(await (await play.fetch("https://api.example/v1/chat", init)).json()).toEqual({ answer: "first" });
    expect(await (await play.fetch("https://api.example/v1/chat", init)).json()).toEqual({
      answer: "second",
    });
  });

  it("refuses to replay a cassette that was never recorded", () => {
    expect(() => new Cassette(join(dir, "none.jsonl"), "replay")).toThrow(/no cassette/);
  });
});

describe("runResumable (EvalRunWorkflow core)", () => {
  const cases = Array.from({ length: 10 }, (_, i) => ({ id: `C${i}`, input: i }));

  it("holds the per-minute rate by waiting", async () => {
    let now = Date.UTC(2026, 11, 16, 10, 0, 0);
    const waits: number[] = [];
    const r = await runResumable({
      statePath: join(dir, "s.json"),
      runId: "rate",
      cases: cases.slice(0, 6),
      run: async (i) => ({ result: i * 2, calls: 2 }),
      dailyCalls: 1000,
      callsPerCase: 2,
      rpm: 4,
      clock: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
    });
    expect(r.done).toBe(6);
    expect(waits).toEqual([60_000, 60_000]);
    expect(r.results).toEqual({ C0: 0, C1: 2, C2: 4, C3: 6, C4: 8, C5: 10 });
  });

  it("stops at the daily quota and carries on from the same state the next day", async () => {
    let now = Date.UTC(2026, 11, 16, 22, 0, 0);
    const ran: number[] = [];
    const opts = {
      statePath: join(dir, "s.json"),
      runId: "quota",
      cases,
      run: async (i: number) => {
        ran.push(i);
        return { result: i, calls: 3 };
      },
      dailyCalls: 12,
      callsPerCase: 3,
      rpm: 1000,
      clock: () => now,
      sleep: async () => {},
    };
    const day1 = await runResumable(opts);
    expect(day1).toMatchObject({
      done: 4,
      pending: 6,
      pausedUntil: "2026-12-17T00:00:00.000Z",
      callsToday: 12,
    });
    // The same day again: nothing fits, nothing runs.
    expect((await runResumable(opts)).done).toBe(4);
    now = Date.UTC(2026, 11, 17, 0, 5, 0);
    const day2 = await runResumable(opts);
    expect(day2).toMatchObject({ done: 8, pending: 2 });
    now = Date.UTC(2026, 11, 18, 0, 5, 0);
    expect(await runResumable(opts)).toMatchObject({ done: 10, pending: 0, pausedUntil: undefined });
    expect(ran).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("puts a case back when the providers ran out mid-case, and gives up on a case that keeps failing", async () => {
    const now = Date.UTC(2026, 11, 16, 10, 0, 0);
    let deferNext = true;
    const r = await runResumable({
      statePath: join(dir, "s.json"),
      runId: "defer",
      cases: cases.slice(0, 3),
      run: async (i) => {
        if (i === 1) throw new Error("bad case");
        if (i === 2 && deferNext) {
          deferNext = false;
          return { deferred: true as const, calls: 1 };
        }
        return { result: i, calls: 1 };
      },
      dailyCalls: 100,
      callsPerCase: 1,
      rpm: 100,
      maxAttempts: 1,
      clock: () => now,
      sleep: async () => {},
    });
    expect(r).toMatchObject({ done: 1, failed: 1, pending: 1 });
    expect(r.pausedUntil).toBe("2026-12-17T00:00:00.000Z");
    const state = JSON.parse(readFileSync(join(dir, "s.json"), "utf8"));
    expect(state.cases.C1).toMatchObject({ status: "failed", error: "bad case" });
    expect(state.cases.C2).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("refuses a state file that belongs to another run", async () => {
    const base = {
      statePath: join(dir, "s.json"),
      cases: [],
      run: async () => ({ result: 0, calls: 0 }),
      dailyCalls: 1,
      callsPerCase: 1,
      rpm: 1,
    };
    await runResumable({ ...base, runId: "one" });
    expect(existsSync(join(dir, "s.json"))).toBe(true);
    await expect(runResumable({ ...base, runId: "two" })).rejects.toThrow(/holds run one/);
  });
});

describe("judge calibration", () => {
  const record = (id: string, explanation: string): AiCaseRecord =>
    ({
      id,
      source: "agent",
      explanation,
      evidence: "PROG:ZR_A:3  CONSTANTS gc_rate TYPE p VALUE 5.",
    }) as AiCaseRecord;

  it("samples a labeling set with both faithful and unfaithful items, the same for a seed", () => {
    const records = Array.from({ length: 30 }, (_, i) =>
      record(`G-${i}`, `Changes \`gc_rate${i}\` in the class.`),
    );
    const a = sampleItems(records, 20, 3);
    expect(a).toHaveLength(20);
    expect(a.filter((i) => i.origin === "run")).toHaveLength(10);
    expect(a.every((i) => i.human === null)).toBe(true);
    expect(sampleItems(records, 20, 3)).toEqual(a);
  });

  it("is reportable only with 60 labels and kappa at least 0.8", () => {
    const items = (n: number): JudgeItem[] =>
      Array.from({ length: n }, (_, i) => ({
        id: `J${i}`,
        case: "G",
        explanation: "",
        evidence: "",
        origin: "run",
        human: i % 2 === 0,
      }));
    const agree = (xs: JudgeItem[]) => xs.map((x) => ({ id: x.id, judge: x.human, unsupported: [] }));
    expect(calibrate(items(60), agree(items(60)))).toMatchObject({ kappa: 1, reportable: true, labeled: 60 });
    expect(calibrate(items(40), agree(items(40)))).toMatchObject({ kappa: 1, reportable: false });
    // A judge that calls everything faithful agrees half the time, at chance.
    const lenient = items(60).map((x) => ({ id: x.id, judge: true, unsupported: [] }));
    const c = calibrate(items(60), lenient);
    expect(c).toMatchObject({ kappa: 0, reportable: false, agreement: 0.5 });
    expect(c.why).toMatch(/below 0.8/);
  });
});

describe("runners", () => {
  it("pins a role to one candidate and refuses a model that isn't one", () => {
    const registry = {
      providers: {},
      roles: {
        reviewer: [
          { provider: "p", model: "a", lab: "x", confirmed: true },
          { provider: "q", model: "b", lab: "y", confirmed: true },
        ],
      },
    };
    expect(pinned(registry as never, { reviewer: "q:b" }).roles.reviewer).toEqual([
      registry.roles.reviewer[1],
    ]);
    expect(() => pinned(registry as never, { reviewer: "q:zzz" })).toThrow(/not a candidate/);
  });
});

describe("AI metrics (docs/metrics.md)", () => {
  const base = {
    title: "",
    gate: "PASS" as const,
    needsHuman: false,
    basis: "",
    source: "agent" as const,
    abstained: false,
    claims: { proposed: 0, kept: 0, dropped: 0, supported: 0 },
    citations: { total: 0, held: 0 },
    tools: { total: 2, ok: 2 },
    outputs: { calls: 2, valid: 2, firstPass: 2 },
    steps: 2,
    aiOnly: { total: 0, correct: 0, labeled: false },
    lines: { expected: 0, cited: 0 },
    durationMs: 10,
    explanation: "",
    evidence: "",
  };
  const rows: AiCaseRecord[] = [
    // A raise the label wants, with a supported AI-only finding in the semantic subset.
    {
      ...base,
      id: "a",
      expected: "WARN",
      final: "WARN",
      claims: { proposed: 2, kept: 1, dropped: 1, supported: 1 },
      citations: { total: 3, held: 2 },
      aiOnly: { total: 1, correct: 1, labeled: true },
      lines: { expected: 1, cited: 1 },
    },
    // An abstention: out of the selective accuracy, and a model given up on after its repair.
    {
      ...base,
      id: "b",
      expected: "BLOCK",
      gate: "BLOCK",
      final: "BLOCK",
      abstained: true,
      outputs: { calls: 3, valid: 2, firstPass: 1 },
    },
    // A wrong raise with an unlabeled AI-only finding: not scored for precision, but counted.
    { ...base, id: "c", expected: "PASS", final: "WARN", aiOnly: { total: 1, correct: 0, labeled: false } },
  ];

  it("computes coverage, selective accuracy, validity and AI-only precision as pre-registered", () => {
    const m = aiMetrics(rows);
    expect(m.decisionAccuracy).toMatchObject({ k: 2, n: 3 });
    expect(m.answerRate).toMatchObject({ k: 2, n: 3 });
    expect(m.selectiveAccuracy).toMatchObject({ k: 1, n: 2 });
    expect(m.raisesCorrect).toMatchObject({ k: 1, n: 2 });
    expect(m.citationValidity).toMatchObject({ k: 1, n: 1 });
    expect(m.citationsHeld).toMatchObject({ k: 2, n: 3 });
    expect(m.claimsDropped).toMatchObject({ k: 1, n: 2 });
    expect(m.structuredValid).toMatchObject({ k: 6, n: 7 });
    expect(m.firstPassValid).toMatchObject({ k: 5, n: 7 });
    expect(m.aiOnlyPrecision).toMatchObject({ k: 1, n: 1 });
    expect(m.aiOnlyUnlabeled).toBe(1);
    expect(m.decisionLowered).toMatchObject({ k: 0, n: 3 });
  });
});
