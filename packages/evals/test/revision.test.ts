import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeRevision, revision } from "../src/run/revision";

describe("revision: the code a run measured", () => {
  let dir = "";
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir })
      .toString()
      .trim();
  const write = (path: string, text: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "triage-rev-"));
    git("init", "-q");
    write("packages/core/a.ts", "export const a = 1;\n");
    write("docs/x.md", "x\n");
    write("evals/published/latest.json", "{}\n");
    git("add", "-A");
    git("commit", "-q", "-m", "init");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("is clean on the commit itself", () => {
    const r = revision(dir);
    expect(r).toEqual({ commit: git("rev-parse", "--short", "HEAD"), dirty: false });
    expect(describeRevision(r)).toBe(r.commit);
  });

  it("ignores docs, notes and published reports", () => {
    write("docs/x.md", "changed\n");
    write("evals/published/latest.json", '{"changed":true}\n');
    expect(revision(dir).dirty).toBe(false);
  });

  it("ignores local files git is told to ignore", () => {
    write(".git/info/exclude", "local/\n");
    write("local/launch.json", "{}\n");
    expect(revision(dir).dirty).toBe(false);
  });

  it("is dirty with a changed or a new source file", () => {
    write("packages/core/b.ts", "export const b = 2;\n");
    expect(revision(dir).dirty).toBe(true);
    rmSync(join(dir, "packages/core/b.ts"));
    write("packages/core/a.ts", "export const a = 3;\n");
    const r = revision(dir);
    expect(r.dirty).toBe(true);
    expect(describeRevision(r)).toBe(`${r.commit} + uncommitted changes`);
  });

  it("outside a repository, the commit is unknown and counts as dirty", () => {
    const bare = mkdtempSync(join(tmpdir(), "triage-norepo-"));
    try {
      expect(revision(bare)).toEqual({ commit: "unknown", dirty: true });
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});
