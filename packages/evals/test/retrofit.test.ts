import { LandscapeIndex, planRetrofit, type RetrofitInput, validateRetrofit } from "@triage/core";
import { describe, expect, it } from "vitest";

// G retrofit. Expected text is specified separately from the merge algorithm.
// Every safe case is a complete executable report checked at the project's release.
const key = "PROG:ZR_TAX";
const defaults = {
  key,
  package: "ZSD",
  config: { protectedPackages: [{ pattern: "ZTPL*", owners: ["LENA"] }] },
};
const golden: Array<{ input: RetrofitInput; expected: "manual" | "auto" | "semi"; result: string | null }> =
  [];
const report = (body: string) => "REPORT zr_tax.\n" + body;
const input = (base: string, n: string, p: string) => ({
  ...defaults,
  base: report(base),
  maintenance: report(n),
  project: report(p),
});
const a = "WRITE 'A'.";
const b = "WRITE 'B'.";
const c = "WRITE 'C'.";
const d = "WRITE 'D'.";
const join = (...lines: string[]) => lines.join("\n");
const ab = join(a, b);
const ac = join(a, c);
const bc = join(b, c);
const abc = join(a, b, c);
for (const [base, n, p, out] of [
  [a, b, a, b],
  [a, ab, a, ab],
  [ab, b, ab, b],
  [ab, a, ab, a],
  [a, b, b, b],
  [a, a, b, b],
  [a, a, a, a],
  [ab, bc, ab, bc],
  [ab, ac, ac, ac],
  [a, join(b, a), a, join(b, a)],
  [a, join(a, ""), a, join(a, "")],
  [ab, join(a, "", b), ab, join(a, "", b)],
  [a, "WRITE '₹'.", a, "WRITE '₹'."],
  [a, "* removed", a, "* removed"],
  [a, "  " + a, a, "  " + a],
  [ab, join(b, a), ab, join(b, a)],
  [abc, ac, abc, ac],
  [abc, abc, bc, bc],
  [abc, join(a, b, b, c), abc, join(a, b, b, c)],
  [a, a + ' "note', a, a + ' "note'],
] as const)
  golden.push({ input: input(base, n, p), expected: "auto", result: report(out) });

const four = join(a, b, c, d);
for (const [base, n, p, out] of [
  [abc, join(d, b, c), join(a, b, d), join(d, b, d)],
  [abc, bc, join(a, b, d), join(b, d)],
  [abc, join(d, b, c), ab, join(d, b)],
  [abc, bc, ab, b],
  [abc, join(d, a, b, c), join(a, b, c, d), join(d, a, b, c, d)],
  [abc, join(a, b, c, d), join(d, b, c), join(d, b, c, d)],
  [abc, join(d, a, b, c), ab, join(d, a, b)],
  [abc, ab, join(d, b, c), join(d, b)],
  [abc, join(a, b, d), bc, join(b, d)],
  [four, join(a, a, c, d), join(a, b, c, c), join(a, a, c, c)],
  [four, join(a, b, d), join(d, b, c, d), join(d, b, d)],
  [four, join(a, b, c), join(a, c, d), ac],
  [four, join("* header", a, b, c, d), join(a, b, c, "* end"), join("* header", a, b, c, "* end")],
  [four, join(a, "", c, d), join(a, b, c, "WRITE '€'."), join(a, "", c, "WRITE '€'.")],
  [four, join(a, b, c, d, ""), join(b, c, d), join(b, c, d, "")],
] as const)
  golden.push({ input: input(base, n, p), expected: "semi", result: report(out) });

for (const patch of [
  { key: "TABL:ZORDERS" },
  { key: "DTEL:ZID" },
  { key: "DOMA:ZNAME" },
  { key: "TTYP:ZITEMS" },
  { key: "VIEW:ZBILL" },
  { key: "DDLS:ZSALES" },
  { key: "TABU:ZCURR" },
  { key: "PROG:SAPMZ" },
  { key: "CLAS:CL_GUI" },
  { key: "INTF:IF_ORDER" },
  { package: "ZTPL" },
  { package: "ztpl_pricing" },
  { package: "" },
  { base: null },
  { maintenance: null },
  { project: null },
  { base: "" },
  { maintenance: " " },
  { project: "" },
  { maintenance: "<<<<<<< conflict" },
  input(a, b, c),
  input(ab, a, ac),
  input(a, ab, ac),
  input(abc, ac, join(a, d, c)),
  { maintenance: "DATA password TYPE string VALUE 'supersecret123'." },
])
  golden.push({ input: { ...input(a, b, a), ...patch }, expected: "manual", result: null });

const idx = new LandscapeIndex({
  systems: [{ sid: "K5D", line: "N+1", role: "DEV", client: "100", components: { SAP_BASIS: "758" } }],
  objects: [{ key, package: "ZSD", versions: [{ v: 1, source: report(a) }] }],
  config: {},
  state: { K5D: { all: 1, objects: {}, customizing: [] } },
  transports: [],
});
describe("G retrofit", () => {
  it("contains 60 cases including 25 manual controls", () => {
    expect(golden).toHaveLength(60);
    expect(golden.filter((g) => g.expected === "manual")).toHaveLength(25);
  });
  golden.forEach(({ input, expected, result }, i) => {
    it("G-RET-" + String(i + 1).padStart(3, "0") + " " + expected, () => {
      const r = planRetrofit(input);
      expect(r.kind, r.reason).toBe(expected);
      expect(r.candidate).toBe(result);
      if (r.candidate)
        expect(
          validateRetrofit(idx, "K5D", new Map([[key, input.project ?? ""]]), key, r.candidate),
        ).toBeNull();
    });
  });
});
