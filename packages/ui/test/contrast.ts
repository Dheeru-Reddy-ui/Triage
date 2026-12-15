/** WCAG 2.2 contrast helpers and a tokens.css reader. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type Theme = "light" | "dark";

export function readTokens(): Record<Theme, Record<string, string>> {
  const css = readFileSync(fileURLToPath(new URL("../tokens.css", import.meta.url)), "utf8");
  const out: Record<Theme, Record<string, string>> = { light: {}, dark: {} };
  for (const m of css.matchAll(/--tr-([a-z-]+):\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\);/gi)) {
    const [, name, light, dark] = m as unknown as [string, string, string, string];
    out.light[name] = light.toLowerCase();
    out.dark[name] = dark.toLowerCase();
  }
  return out;
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** [foreground, background, minimum ratio]. 4.5 for text, 3 for focus rings, control borders and fills. */
export const PAIRS: Array<[string, string, number]> = [
  ...["ink", "ink-muted", "ink-subtle"].flatMap((fg) =>
    ["canvas", "surface", "surface-muted"].map((bg): [string, string, number] => [fg, bg, 4.5]),
  ),
  ["accent-text", "canvas", 4.5],
  ["accent-text", "surface", 4.5],
  ["accent-text", "accent-soft", 4.5],
  ["ink", "accent-soft", 4.5],
  ["accent-contrast", "accent", 4.5],
  ...["pass", "warn", "block"].flatMap(
    (s): Array<[string, string, number]> => [
      [s, "canvas", 4.5],
      [s, "surface", 4.5],
      [s, "surface-muted", 4.5],
      [s, `${s}-soft`, 4.5],
      [`${s}-contrast`, `${s}-solid`, 4.5],
      [`${s}-solid`, "surface", 3],
    ],
  ),
  ["focus", "canvas", 3],
  ["focus", "surface", 3],
  ["control-border", "surface", 3],
  ["control-border", "canvas", 3],
];
