import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { renameRetrying, writeFileAtomic } from "../src/harness/atomic";

const failure = (code: string) => Object.assign(new Error(code), { code });

describe("atomic writes", () => {
  const dir = mkdtempSync(join(tmpdir(), "triage-atomic-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("writes through a temporary file and replaces what was there", () => {
    const path = join(dir, "nested", "state.json");
    writeFileAtomic(path, "one\n");
    writeFileAtomic(path, "two\n");
    expect(readFileSync(path, "utf8")).toBe("two\n");
  });

  it("retries while another process briefly holds the file, as Windows reports it", () => {
    const from = join(dir, "a.tmp");
    const to = join(dir, "a.json");
    writeFileSync(from, "new\n");
    writeFileSync(to, "old\n");
    const codes = ["EPERM", "EBUSY"];
    const waits: number[] = [];
    renameRetrying(
      from,
      to,
      (f, t) => {
        const code = codes.shift();
        if (code) throw failure(code);
        renameSync(f, t);
      },
      (ms) => waits.push(ms),
    );
    expect(readFileSync(to, "utf8")).toBe("new\n");
    expect(waits).toEqual([20, 40]);
  });

  it("gives up after about two seconds", () => {
    const waits: number[] = [];
    const held = () => {
      throw failure("EACCES");
    };
    expect(() => renameRetrying("x", "y", held, (ms) => waits.push(ms))).toThrow("EACCES");
    const waited = waits.reduce((a, b) => a + b, 0);
    expect(waited).toBeGreaterThanOrEqual(2_000);
    expect(waited).toBeLessThan(2_300);
  });

  it("doesn't retry other errors", () => {
    const waits: number[] = [];
    const missing = () => {
      throw failure("ENOENT");
    };
    expect(() => renameRetrying("x", "y", missing, (ms) => waits.push(ms))).toThrow("ENOENT");
    expect(waits).toEqual([]);
  });
});
