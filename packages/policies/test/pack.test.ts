/**
 * The built-in pack: its Rego tests (each one a test here), the embedded copy against rego/, the
 * pack's identity and layering, and decisions as TRiage asks for them.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script, no types
import { readPack } from "../scripts/embed.mjs";
import {
  BUILTIN_FILES,
  CONFIG_PATH,
  CONTROLS,
  checkConfig,
  isPackPath,
  layerFiles,
  PolicyError,
  type PolicyInput,
  packHash,
  productionFiles,
  ReleasePolicy,
  testFilesOf,
  testPack,
} from "../src/index";

const rego = join(dirname(fileURLToPath(import.meta.url)), "..", "rego");

describe("the pack's Rego tests", () => {
  const report = testPack(BUILTIN_FILES);

  it("compile and run", () => {
    expect(report.problems).toEqual([]);
    expect(report.passed).toBeGreaterThan(60);
  });

  it.each(report.results.map((r) => [`${r.package}.${r.name}`, r] as const))("%s", (_, r) => {
    expect(r.error ?? "").toBe("");
    expect(r.pass || r.skipped).toBe(true);
  });
});

describe("the embedded pack", () => {
  it("is rego/ as it stands (run `pnpm --filter @triage/policies embed` after changing it)", () => {
    expect(BUILTIN_FILES).toEqual(readPack(rego));
  });

  it("decides with every file but the tests", () => {
    const files = Object.keys(productionFiles(BUILTIN_FILES));
    expect(files).toContain("triage/release.rego");
    expect(files).toContain("triage/config/data.json");
    expect(files.some((f) => f.endsWith("_test.rego"))).toBe(false);
    for (const c of CONTROLS) expect(files).toContain(`triage/controls/${c}.rego`);
  });

  it("is identified by its deciding files only", () => {
    const h = packHash(BUILTIN_FILES);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(packHash(productionFiles(BUILTIN_FILES))).toBe(h);
    expect(packHash(layerFiles({ "triage/controls/sod_test.rego": "package x_test\n" }))).toBe(h);
    expect(
      packHash(layerFiles({ "triage/controls/sod.rego": `${BUILTIN_FILES["triage/controls/sod.rego"]}\n` })),
    ).not.toBe(h);
  });

  it("takes a workspace's files over its own", () => {
    expect(isPackPath("triage/controls/acme.rego")).toBe(true);
    expect(isPackPath("triage/config/data.json")).toBe(true);
    for (const bad of [
      "../etc/passwd",
      "triage/../x.rego",
      "triage/X.rego",
      "other/x.rego",
      "triage/x.txt",
      "triage/x.json",
    ])
      expect(isPackPath(bad), bad).toBe(false);
    expect(() => layerFiles({ "triage/../x.rego": "" })).toThrow(PolicyError);
    const removed = layerFiles({ "triage/controls/freeze.rego": null });
    expect(removed["triage/controls/freeze.rego"]).toBeUndefined();
    expect(layerFiles({ "triage/acme.rego": "package triage.acme\r\n" })["triage/acme.rego"]).toBe(
      "package triage.acme\n",
    );
  });
});

const meera = { key: "persona:meera", name: "Meera", role: "release_manager", sap: "MEERA" };
const sara = { key: "persona:sara", name: "Sara", role: "qa", sap: "SARA" };
const arjun = { key: "persona:arjun", name: "Arjun", role: "cab", sap: "ARJUN" };
const manifest = "ab".repeat(32);

function deployInput(over: Partial<PolicyInput> = {}): PolicyInput {
  return {
    point: "deploy",
    now: "2026-12-16T02:00:00Z",
    actor: meera,
    release: {
      id: "rel-1",
      name: "Pricing campaign",
      kind: "normal",
      manifest_hash: manifest,
      stages: [
        { id: "approve-qa", kind: "approval", role: "qa" },
        { id: "approve-cab", kind: "approval", role: "cab" },
        { id: "policy-K4P", kind: "policy", system: "K4P" },
        { id: "deploy-K4P", kind: "deploy", system: "K4P" },
      ],
    },
    items: [
      {
        ref: "K4DK900231",
        kind: "transport",
        ticket: "SD-1057",
        author: "PRIYA",
        owners: ["PRIYA"],
        objects: [{ key: "PROG:ZR_SD_PRICING", type: "PROG", name: "ZR_SD_PRICING", package: "ZKST_SD" }],
        tests: [],
      },
    ],
    approvals: [
      {
        stage: "approve-qa",
        role: "qa",
        decision: "approve",
        by: sara,
        at: "2026-12-15T11:00:00Z",
        evidence: { link: "https://qa.example.test/runs/7" },
      },
      {
        stage: "approve-cab",
        role: "cab",
        decision: "approve",
        by: arjun,
        at: "2026-12-15T12:00:00Z",
        signed: { verified: true, manifest_hash: manifest },
      },
    ],
    deploy: { system: "K4P", production: true },
    landscape: { ticket_pattern: "^[A-Z][A-Z0-9]+-\\d+$" },
    ...over,
  };
}

describe("decisions", () => {
  const policy = new ReleasePolicy();

  // AWS describes 45 interfaces in the adidas S/4HANA program. Only that count is sourced.
  it("withholds production when one of 45 API contracts lacks evidence", () => {
    const input = deployInput();
    const tests = Array.from({ length: 45 }, (_, i) => ({ id: "ERP_API_" + (i + 1), kind: "contract" }));
    const runs = tests.map((t) => ({ test: t.id, result: "passed" }));
    const check = (n: number) =>
      policy.decide({
        ...input,
        items: input.items.map((item) => ({ ...item, tests })),
        approvals: input.approvals.map((a) =>
          a.role === "qa" ? { ...a, evidence: { runs: runs.slice(0, n) } } : a,
        ),
      });
    expect(check(44)).toMatchObject({
      allow: false,
      deny: [{ rule: "affected_test", message: expect.stringContaining("ERP_API_45") }],
    });
    expect(check(45).allow).toBe(true);
  });

  it("allows the demo release and says why another is denied", () => {
    expect(policy.decide(deployInput())).toEqual({ allow: true, deny: [], warn: [] });
    const d = policy.decide(
      deployInput({ actor: { key: "persona:priya", name: "Priya", role: "developer", sap: "PRIYA" } }),
    );
    expect(d.allow).toBe(false);
    expect(d.deny).toEqual([
      {
        control: "sod",
        rule: "author",
        level: "deny",
        message: "Priya wrote K4DK900231, so can't deploy this release",
        subject: "K4DK900231",
      },
    ]);
  });

  it("reads its configuration from data.json, which a workspace can replace", () => {
    expect(policy.config()).toMatchObject({ urgent: { max_items: 3 }, controls: { sod: "deny" } });
    const data = JSON.parse(BUILTIN_FILES["triage/config/data.json"] ?? "{}");
    data.controls.sod = "warn";
    const lenient = new ReleasePolicy(layerFiles({ "triage/config/data.json": JSON.stringify(data) }));
    expect(lenient.hash).not.toBe(policy.hash);
    const d = lenient.decide(deployInput({ actor: { key: "persona:priya", name: "Priya", sap: "PRIYA" } }));
    expect(d.allow).toBe(true);
    expect(d.warn.map((f) => [f.control, f.level])).toEqual([["sod", "warn"]]);
  });

  it("fails closed: a missing control allows nothing, a broken pack doesn't load, a broken decision throws", () => {
    const missing = new ReleasePolicy(
      layerFiles({ "triage/controls/sod.rego": null, "triage/controls/sod_test.rego": null }),
    );
    expect(missing.decide(deployInput()).allow).toBe(false);

    expect(
      () =>
        new ReleasePolicy(
          layerFiles({
            "triage/controls/ticket.rego": "package triage.controls.ticket\n\nfindings contains x if {\n",
          }),
        ),
    ).toThrow(/doesn't compile/);
    try {
      new ReleasePolicy(
        layerFiles({
          "triage/controls/ticket.rego": "package triage.controls.ticket\n\nfindings contains x if y\n",
        }),
      );
    } catch (e) {
      expect((e as PolicyError).problems[0]).toMatchObject({ file: "triage/controls/ticket.rego", line: 3 });
    }

    const typeError = new ReleasePolicy(
      layerFiles({
        "triage/controls/ticket.rego":
          "package triage.controls.ticket\n\nfindings contains x if x := input.release.id + 1\n",
      }),
    );
    expect(() => typeError.decide(deployInput())).toThrow(/couldn't decide/);
    const noDecision = new ReleasePolicy(
      layerFiles({ "triage/release.rego": "package triage.release\n\nallow := true\n" }),
    );
    expect(() => noDecision.decide(deployInput())).toThrow(/decision is undefined/);
    expect(() => policy.decide({ ...deployInput(), point: "merge" as "deploy" })).toThrow(
      /unknown decision point/,
    );
  });

  it("decides in well under a millisecond (a regression guard; the backtest benchmark is the real check)", () => {
    const inputs = Array.from({ length: 300 }, (_, i) =>
      deployInput({ actor: i % 7 === 0 ? { key: "persona:priya", name: "Priya", sap: "PRIYA" } : meera }),
    );
    let best = Number.POSITIVE_INFINITY;
    let denied = 0;
    for (let round = 0; round < 3; round++) {
      denied = 0;
      const started = performance.now();
      for (const input of inputs) if (!policy.decide(input).allow) denied++;
      best = Math.min(best, (performance.now() - started) / inputs.length);
    }
    expect(denied).toBe(43);
    expect(best).toBeLessThan(1.5);
  });
});

describe("a workspace's configuration", () => {
  const shipped = JSON.parse(BUILTIN_FILES[CONFIG_PATH] ?? "{}") as Record<string, unknown>;
  const withConfig = (patch: Record<string, unknown>) => JSON.stringify({ ...shipped, ...patch });
  const warnSignatures = withConfig({
    controls: { ...(shipped.controls as Record<string, string>), signatures: "warn" },
  });

  it("is the workspace's to change: the tests run against the shipped one", () => {
    const layers = { [CONFIG_PATH]: warnSignatures };
    // Against the workspace's own settings the tests that pin the shipped behaviour would fail …
    expect(testPack(layerFiles(layers)).ok).toBe(false);
    // … so they check the pack's logic with the shipped settings,
    const files = testFilesOf(layers);
    expect(files[CONFIG_PATH]).toBe(BUILTIN_FILES[CONFIG_PATH]);
    expect(testPack(files).ok).toBe(true);
    // and the workspace's settings are checked on their own, then decide.
    expect(checkConfig(layerFiles(layers))).toEqual([]);
    const decided = new ReleasePolicy(layerFiles(layers));
    expect(decided.config()).toMatchObject({ controls: { signatures: "warn" } });
  });

  it("names each control's mode deny, warn or off, and maps people to SAP users", () => {
    expect(checkConfig(BUILTIN_FILES)).toEqual([]);
    const bad = layerFiles({
      [CONFIG_PATH]: withConfig({ controls: { sod: "maybe" }, people: { "persona:kiran": "PRIYA" } }),
    });
    expect(checkConfig(bad).map((p) => p.message)).toEqual([
      'controls.sod is deny, warn or off, not "maybe"',
      "people maps a person's key to a list of SAP user names",
    ]);
    expect(checkConfig(layerFiles({ [CONFIG_PATH]: "{" }))[0]?.message).toMatch(/isn't JSON/);
  });

  it("still lets the pack decide the fixtures' inputs", () => {
    // A landscape that names no ticket format leaves the format to the configuration: a broken one
    // can't decide a deploy.
    const fixtures = (BUILTIN_FILES["triage/fixtures_test.rego"] ?? "").replace(
      /^\s*"ticket_pattern": .*\n/m,
      "",
    );
    const files = layerFiles({
      "triage/fixtures_test.rego": fixtures,
      [CONFIG_PATH]: withConfig({ ticket: { pattern: "(" } }),
    });
    const problems = checkConfig(files);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ file: CONFIG_PATH });
    expect(problems[0]?.message).toMatch(/can't decide the deploy fixture/);
  });
});
