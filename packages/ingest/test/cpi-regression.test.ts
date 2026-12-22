import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parseTestReport } from "../src/tests";

it("compares a fresh recording, emits importable results and fails closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "triage-cpi-"));
  try {
    const request = { method: "POST", path: "/prices", body: "{}" };
    const response = { status: 201, body: "OK" };
    const suite = join(dir, "suite.json");
    const observed = join(dir, "recordings.json");
    const script = fileURLToPath(new URL("../../../scripts/check-cpi.mjs", import.meta.url));
    writeFileSync(
      suite,
      JSON.stringify({
        cases: [{ id: "pricing/1", iflow: "IFLW:Pricing_Replication", request, expect: response }],
      }),
    );
    function run(input: unknown) {
      writeFileSync(observed, JSON.stringify(input));
      return spawnSync(process.execPath, [script, suite, observed, "CPI-SYNC"], { encoding: "utf8" });
    }
    const passed = run([{ request, response }]);
    expect(passed.status).toBe(0);
    expect(parseTestReport("csv", passed.stdout)).toEqual([{ test: "CPI-SYNC", result: "passed" }]);
    for (const input of [
      [],
      [{ request, response: { ...response, status: 409 } }],
      [{ request, response: { ...response, body: "unexpected" } }],
      [{ request: { ...request, path: "/other" }, response }],
    ]) {
      const failed = run(input);
      expect(failed.status).toBe(1);
      expect(failed.stdout).toContain("CPI-SYNC,failed");
    }
    expect(run(null)).toMatchObject({ status: 2, stdout: "" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
