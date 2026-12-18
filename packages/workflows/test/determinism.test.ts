/**
 * Workflow code must replay the same way every time (ADR-023), on TRiage's engine and in Temporal's
 * sandbox: no clock, no randomness, no timers, no I/O. This reads the sources that run inside a
 * workflow and fails on any call that would break replay.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..", "src");
const WORKFLOW_CODE = [
  "context.ts",
  ...readdirSync(join(src, "release")).map((f) => `release/${f}`),
  "temporal/context.ts",
  "temporal/shared.ts",
  "temporal/workflows.ts",
];
const FORBIDDEN: Array<[RegExp, string]> = [
  [/\bDate\.now\s*\(/, "Date.now(): use ctx.now()"],
  [/new Date\(\s*\)/, "new Date(): use ctx.now()"],
  [/\bMath\.random\b/, "Math.random: use ctx.uuid()"],
  [/\bset(Timeout|Interval|Immediate)\s*\(/, "timers: use ctx.sleepUntil()"],
  [/\bprocess\./, "process: workflows read only their input"],
  [/\bfetch\s*\(/, "fetch: I/O belongs in an activity"],
  [/\bcrypto\./, "crypto: use ctx.uuid()"],
];
const ALLOWED_IMPORTS = /^(\.\.?\/|@temporalio\/workflow$)/;
/** Temporal's sandbox replaces Date with the workflow task's time, so its context may read it. */
const EXEMPT: Record<string, string[]> = { "temporal/context.ts": ["Date.now(): use ctx.now()"] };

/** The code without comments, so prose about what's forbidden doesn't count. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("workflow code stays deterministic", () => {
  for (const file of WORKFLOW_CODE)
    it(file, () => {
      const text = code(readFileSync(join(src, file), "utf8"));
      for (const [pattern, why] of FORBIDDEN)
        if (!EXEMPT[file]?.includes(why)) expect(pattern.test(text), `${file}: ${why}`).toBe(false);
      for (const m of text.matchAll(/from\s+"([^"]+)"/g))
        expect(ALLOWED_IMPORTS.test(m[1] as string), `${file} imports ${m[1]}`).toBe(true);
    });

  it("would catch a clock read", () => {
    const text = code("const t = Date.now(); // fine in a comment: Math.random");
    expect(FORBIDDEN.some(([p]) => p.test(text))).toBe(true);
    expect(/Math\.random/.test(text)).toBe(false);
  });
});
