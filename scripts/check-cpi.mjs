/** Offline comparison for the change page's sanitized regression download. Never send HTTP. */
import { readFileSync, statSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

function load(path) {
  if (!path || statSync(path).size > 4 * 1024 * 1024) throw new Error("Missing or oversized file");
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}
function compare(suite, observed) {
  if (
    !Array.isArray(suite?.cases) ||
    !suite.cases.length ||
    suite.cases.length > 20 ||
    !Array.isArray(observed)
  )
    throw new Error("Invalid regression data");
  if (suite.cases.length !== observed.length) return false;
  return suite.cases.every(({ request, expect }, i) => {
    if (
      !request ||
      typeof request.path !== "string" ||
      typeof request.method !== "string" ||
      typeof request.body !== "string" ||
      !Number.isInteger(expect?.status) ||
      expect.status < 100 ||
      expect.status > 599 ||
      typeof expect.body !== "string"
    )
      throw new Error("Invalid case");
    return (
      isDeepStrictEqual(request, observed[i]?.request) && isDeepStrictEqual(expect, observed[i]?.response)
    );
  });
}

try {
  const [suite, actual, id] = process.argv.slice(2);
  if (!id || !/^[A-Za-z0-9_][\w./-]{0,159}$/.test(id)) throw new Error("Invalid catalog ID");
  const ok = compare(load(suite), load(actual));
  process.stdout.write("test,result\n" + id + "," + (ok ? "passed" : "failed") + "\n");
  if (!ok) process.exitCode = 1;
} catch {
  console.error(
    "Expected a downloaded suite, new sanitized recordings in the same order and a catalog ID. No results emitted.",
  );
  process.exitCode = 2;
}
