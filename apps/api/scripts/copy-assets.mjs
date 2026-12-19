// Files the bundle can't inline, copied next to dist/server.mjs. The evidence PDF's text layout
// (pdfkit -> fontkit -> unicode-properties) reads data.trie through import.meta.url, so it has to sit
// beside the bundle. pdfkit's standard fonts are registered from their modules and need no files.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const from = (file, name) => createRequire(file).resolve(name);
const services = fileURLToPath(new URL("../../../packages/services/package.json", import.meta.url));
const trie = from(from(from(services, "pdfkit"), "fontkit"), "unicode-properties/data.trie");
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
mkdirSync(dist, { recursive: true });
copyFileSync(trie, `${dist}data.trie`);
console.log("copied data.trie");
