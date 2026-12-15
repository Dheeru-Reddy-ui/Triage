import { describe, expect, it } from "vitest";
import { contrast, PAIRS, readTokens, type Theme } from "./contrast";

const tokens = readTokens();

describe("design tokens", () => {
  it("define every colour for both themes", () => {
    expect(Object.keys(tokens.light).length).toBeGreaterThanOrEqual(25);
    expect(Object.keys(tokens.light).sort()).toEqual(Object.keys(tokens.dark).sort());
  });

  it("have no pair that references a missing token", () => {
    const missing = PAIRS.flatMap((p) => p.slice(0, 2) as string[]).filter((n) => !(n in tokens.light));
    expect(missing).toEqual([]);
  });

  for (const theme of ["light", "dark"] as Theme[]) {
    it(`meet WCAG 2.2 AA for every text and control pair in ${theme} mode`, () => {
      const failures = PAIRS.map(([fg, bg, min]) => ({
        pair: `${fg} on ${bg}`,
        ratio: Number(contrast(tokens[theme][fg] as string, tokens[theme][bg] as string).toFixed(2)),
        min,
      })).filter((r) => r.ratio < r.min);
      expect(failures).toEqual([]);
    });
  }

  it("computes contrast the WCAG way", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });
});
