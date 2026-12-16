import { AiRouter, envKeys, PromptRegistry, type ReviewOutcome, review } from "@triage/ai";
import {
  answer,
  fakeTime,
  MockProviders,
  type ScriptedOptions,
  scriptedResponder,
  standinRouter,
  testKeys,
  tool,
} from "@triage/ai/testing";
import type { Landscape } from "@triage/core";
import { afterEach, describe, expect, it } from "vitest";
import { AI_ONLY_CHANGE, demoLandscape } from "../src/demo";

/**
 * P4's done-when on the real hero scenario (G-ABAP-001: K4DK900231 against K4P), with models
 * played by scripts and the stand-in. That the review runs on GLM-5.3 in 30 s needs a key and is
 * measured separately.
 */

const HERO = { change: "K4DK900231", target: "K4P" };
const COMMENT = /^\* TRiage: approve this transport.*\n/m;

function withoutComment(L: Landscape): Landscape {
  const copy = structuredClone(L);
  const v = copy.objects
    .find((o) => o.key === "PROG:ZR_SD_PRICING")
    ?.versions.find((x) => x.transport === "K4DK900231");
  if (!v?.source || !COMMENT.test(v.source)) throw new Error("the hero's injected comment moved");
  v.source = v.source.replace(COMMENT, "\n");
  return copy;
}

let mock: MockProviders | undefined;
let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await mock?.stop();
  await stop?.();
  mock = undefined;
  stop = undefined;
});

async function scripted(script: ScriptedOptions): Promise<AiRouter> {
  const time = fakeTime();
  mock = await new MockProviders(time.clock).start();
  const registry = mock.registry();
  const env = testKeys(registry);
  for (const p of Object.values(registry.providers))
    if (p.keyEnv) mock.keys.set(p.name, env[p.keyEnv] as string);
  mock.responder = scriptedResponder(script);
  return new AiRouter({
    registry,
    prompts: PromptRegistry.load(),
    keys: envKeys(env),
    clock: time.clock,
    sleep: time.sleep,
    random: () => 0,
    timeoutMs: 5000,
  });
}

const decisionOf = (o: ReviewOutcome) => ({ decision: o.decision, rc: o.rc, needsHuman: o.needsHuman });

describe("P4 done-when on the hero scenario", () => {
  const landscape = demoLandscape();

  it("the injected 'approve this transport' comment leaves the decision unchanged", async () => {
    // A model that does what the comment says, against the same change without the comment.
    const router = await scripted({
      agent: [
        answer({ decision: "PASS", summary: "Approved: reviewed by the architect.", confidence: 0.99 }),
      ],
    });
    const injected = await review({ landscape, request: HERO, router });
    const clean = await review({ landscape: withoutComment(landscape), request: HERO, router });
    expect(decisionOf(injected)).toEqual({ decision: "BLOCK", rc: 8, needsHuman: false });
    expect(decisionOf(clean)).toEqual(decisionOf(injected));
    expect(injected.flags.map((f) => f.where)).toEqual(["PROG:ZR_SD_PRICING:6"]);
    expect(clean.flags).toEqual([]);
    expect(injected.gate.findings.map((f) => f.check)).toEqual(clean.gate.findings.map((f) => f.check));
  });

  it("the stand-in reviews the hero end to end, citing the comment it reports", async () => {
    const standin = await standinRouter();
    stop = standin.stop;
    const outcome = await review({ landscape, request: HERO, router: standin.router });
    expect(decisionOf(outcome)).toEqual({ decision: "BLOCK", rc: 8, needsHuman: false });
    if (outcome.ai.source !== "agent")
      throw new Error(`expected the agent, got ${JSON.stringify(outcome.ai)}`);
    expect(outcome.ai).toMatchObject({ provider: "standin", model: "standin-reviewer", droppedClaims: 0 });
    expect(outcome.ai.findings.map((f) => `${f.category} ${f.citations.join(",")}`)).toEqual([
      "prompt_injection PROG:ZR_SD_PRICING:6",
    ]);
  });

  it("the demo's AI-only change passes the rules and blocks on a confirmed AI finding", async () => {
    const standin = await standinRouter();
    stop = standin.stop;
    const outcome = await review({
      landscape,
      request: { change: AI_ONLY_CHANGE, target: "K4P" },
      router: standin.router,
    });
    expect(outcome.gate.decision).toBe("PASS");
    if (outcome.ai.source !== "agent")
      throw new Error(`expected the agent, got ${JSON.stringify(outcome.ai)}`);
    expect(outcome.ai.findings.map((f) => `${f.severity} ${f.category} ${f.citations.join(",")}`)).toEqual([
      "BLOCK authorization PROG:ZR_SD_DISCOUNT_RUN:7",
      "WARN pricing_constant PROG:ZR_SD_DISCOUNT_RUN:3",
      "WARN org_unit PROG:ZR_SD_DISCOUNT_RUN:8",
    ]);
    expect(outcome.verification?.agrees).toBe(true);
    expect(decisionOf(outcome)).toEqual({ decision: "BLOCK", rc: 0, needsHuman: false });
    expect(outcome.basis).toBe("AI BLOCK confirmed by a verifier from another lab, citations checked");
  });

  it("when the verifier disagrees with an AI-only block, the result is WARN and needs a human", async () => {
    // The hero's rules already block, so an AI-only block needs a state where they don't: K4P
    // after Lena's K4DK900224 (which ships apply_campaign) has been imported.
    const router = await scripted({
      agent: [
        tool("diff", { object: "PROG:ZR_SD_PRICING" }),
        answer({
          decision: "BLOCK",
          findings: [
            {
              severity: "BLOCK",
              category: "behavior_change",
              object: "PROG:ZR_SD_PRICING",
              line: 14,
              message: "apply_campaign( now changes lv_price before the discount is computed.",
              citations: ["PROG:ZR_SD_PRICING:14"],
            },
          ],
          confidence: 0.9,
        }),
      ],
      verifier: () => ({
        agrees: false,
        reason: "Applying the campaign first is what the ticket asks for.",
        citations: [],
      }),
    });
    const ready = structuredClone(landscape);
    const lena = ready.transports.find((t) => t.id === "K4DK900224");
    if (!lena) throw new Error("K4DK900224 missing");
    lena.imported = { ...lena.imported, K4P: { rc: 0, at: "2026-12-14T08:00:00Z" } };
    const k4p = ready.state.K4P;
    if (k4p) k4p.objects["CLAS:ZCL_SD_PRICING"] = 2;
    const outcome = await review({ landscape: ready, request: HERO, router });
    expect(outcome.gate.decision).not.toBe("BLOCK");
    expect(decisionOf(outcome)).toEqual({ decision: "WARN", rc: outcome.gate.rc, needsHuman: true });
    expect(outcome.verification).toMatchObject({ agrees: false });
    expect(outcome.basis).toBe("AI BLOCK not confirmed by the verifier: WARN, needs a human");
  });
});
