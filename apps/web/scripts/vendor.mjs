// Copies the browser assets TRiage self-hosts (no CDN, I.5) into public/vendor, which git ignores:
// Monaco's AMD build for the diff editor and ELK's layout worker for the graphs. Skips work already
// done for the same versions. Runs before `dev` and `build`.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const out = join(app, "public", "vendor");
const fromWeb = createRequire(join(app, "package.json"));
const fromUi = createRequire(join(app, "..", "..", "packages", "ui", "package.json"));

/** A package's folder as Node would find it (some packages don't export their package.json). */
function pkgDir(require, name) {
  for (const p of require.resolve.paths(name) ?? [])
    if (existsSync(join(p, name, "package.json"))) return join(p, name);
  throw new Error(`vendor: ${name} is not installed`);
}

function copy(name, pkg, files) {
  const version = JSON.parse(readFileSync(pkg, "utf8")).version;
  const dest = join(out, name);
  const stamp = join(dest, ".version");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === version)
    return console.log(`vendor: ${name} ${version} present`);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const [from, to] of files) cpSync(from, join(dest, to), { recursive: true });
  writeFileSync(stamp, version);
  console.log(`vendor: copied ${name} ${version}`);
}

const monaco = pkgDir(fromWeb, "monaco-editor");
copy("monaco", join(monaco, "package.json"), [[join(monaco, "min", "vs"), "vs"]]);

const elk = pkgDir(fromUi, "elkjs");
copy("elk", join(elk, "package.json"), [[join(elk, "lib", "elk-worker.min.js"), "elk-worker.min.js"]]);
