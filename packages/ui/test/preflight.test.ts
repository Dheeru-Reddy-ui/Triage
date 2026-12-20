import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

/**
 * preflight.css is Tailwind's preflight with one rule changed (its header says why). This keeps the
 * copy honest: after a Tailwind upgrade it fails until the copy is taken again from the new version.
 */
const require = createRequire(import.meta.url);
const upstream = readFileSync(require.resolve("tailwindcss/preflight.css"), "utf8");
const ours = readFileSync(new URL("../preflight.css", import.meta.url), "utf8");
const version = (require("tailwindcss/package.json") as { version: string }).version;

const RESET = "*,\n::after,\n::before,\n::backdrop,\n::file-selector-button {";
const OURS = "*,\n::file-selector-button {";

describe("the design system's preflight", () => {
  it("names the Tailwind version it was taken from", () => {
    expect(ours).toContain(`Tailwind CSS ${version}'s preflight`);
  });

  it("is Tailwind's, except that the reset leaves ::before, ::after and ::backdrop alone", () => {
    expect(upstream.split(RESET)).toHaveLength(2);
    const body = ours.slice(ours.indexOf("*/\n\n") + 4);
    expect(body).toBe(upstream.replace(RESET, OURS));
  });

  it("styles no pseudo-element for every element", () => {
    const universal = /(^|,)\s*(\*)?::?(before|after|backdrop)\s*(,|\{)/m;
    expect(ours.slice(ours.indexOf("*/\n\n") + 4)).not.toMatch(universal);
  });
});
