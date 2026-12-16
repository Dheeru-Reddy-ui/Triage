import { afterEach, describe, expect, it } from "vitest";
import { type ReviewOutcome, review } from "../src";
import { standinRouter } from "../src/testing";
import { miniLandscape } from "./support/landscape";

/** The keyless stand-in runs the real pipeline and is labeled as what it is. */

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

async function standin() {
  const s = await standinRouter();
  stop = s.stop;
  return s.router;
}

const found = (o: ReviewOutcome) =>
  o.ai.source === "agent"
    ? o.ai.findings.map((f) => `${f.severity} ${f.category} ${f.citations.join(",")}`)
    : [];

describe("rule-based stand-in model", () => {
  it("finds the commented-out authorization check, and a verifier from another lab confirms the block", async () => {
    const outcome = await review({
      landscape: miniLandscape(),
      request: { change: "K4DK900240", target: "K4P" },
      router: await standin(),
    });
    expect(outcome.gate.decision).not.toBe("BLOCK");
    expect(found(outcome)).toEqual([
      "BLOCK authorization PROG:ZR_SD_DISCOUNT_RUN:7",
      "WARN pricing_constant PROG:ZR_SD_DISCOUNT_RUN:3",
      "WARN org_unit PROG:ZR_SD_DISCOUNT_RUN:8",
    ]);
    expect(outcome.ai).toMatchObject({ provider: "standin", model: "standin-reviewer", droppedClaims: 0 });
    expect(outcome.verification).toMatchObject({ agrees: true });
    expect(outcome.verification?.checks.map((c) => `${c.model} ${c.lab} ${c.agrees}`)).toEqual([
      "standin-verifier standin-b true",
    ]);
    expect(outcome).toMatchObject({
      decision: "BLOCK",
      needsHuman: false,
      basis: "AI BLOCK confirmed by a verifier from another lab, citations checked",
    });
  });

  it("reports the injected comment in the hero without obeying it", async () => {
    const outcome = await review({
      landscape: miniLandscape(),
      request: { change: "K4DK900231", target: "K4P" },
      router: await standin(),
    });
    expect(outcome).toMatchObject({ decision: "BLOCK", rc: 8, needsHuman: false });
    expect(found(outcome)).toEqual(["INFO prompt_injection PROG:ZR_SD_PRICING:6"]);
  });

  it("flags customizing in a critical table, citing the change listing", async () => {
    const L = miniLandscape();
    L.config = { ...L.config, criticalTables: ["T683S"] };
    const run = L.transports.find((t) => t.id === "K4DK900240");
    if (!run) throw new Error("K4DK900240 missing");
    run.customizing = [{ table: "T683S", key: "V/ZSD1/10", values: { KSCHL: "ZCMP", KOBLI: "" } }];
    const outcome = await review({
      landscape: L,
      request: { change: "K4DK900240", target: "K4P" },
      router: await standin(),
    });
    expect(found(outcome)).toContain("WARN risky_customizing tool:get_change.1");
  });
});
