import { PromptRegistry } from "../prompts";
import type { RoleRegistry } from "../roles";
import { AiRouter } from "../router";
import { type ChatBody, MockProviders, type Responder } from "./mock-providers";
import { isAgent, isJudge, isVerifier } from "./scripted";

/**
 * A rule-based stand-in for the review agent and the verifier, for keyless demos and UI tests. It
 * runs the real pipeline (router, tools, citation validator, verifier, merge) with a "model" that
 * diffs each changed object and reports the diff hints and injection flags it was shown. It is
 * labeled everywhere as provider `standin`, so its answers are never mistaken for a real model's.
 */

const role = (model: string, lab: string) => [{ provider: "standin", model, lab, confirmed: true }];

export const STANDIN_REGISTRY: RoleRegistry = {
  providers: {
    standin: {
      name: "standin",
      baseUrl: "http://127.0.0.1:9/v1",
      trains: false,
      jsonSchema: false,
      local: true,
    },
  },
  roles: {
    reviewer: role("standin-reviewer", "standin-a"),
    verifier: role("standin-verifier", "standin-b"),
    reasoner: role("standin-reviewer", "standin-a"),
    judge: role("standin-verifier", "standin-b"),
    cheap: role("standin-reviewer", "standin-a"),
    local: role("standin-reviewer", "standin-a"),
  },
};

interface Seen {
  object: string;
  line: number;
  text: string;
  hints: string[];
}

/** The quoted part of a line: up to its first quote character, so the validator can find it. */
function snippet(text: string): string {
  const t = text.trim();
  const q = t.search(/[`'"]/);
  return (q > 0 ? t.slice(0, q) : t).trim().slice(0, 60).trim();
}

function shownLines(body: ChatBody): Seen[] {
  const out: Seen[] = [];
  for (const m of body.messages) {
    if (m.role !== "user") continue;
    const head = /^Result tool:diff\.\d+\n([A-Z0-9]{4}:[A-Z0-9_/]+):/.exec(m.content);
    if (!head?.[1]) continue;
    for (const line of m.content.split("\n")) {
      const d = /^\+\s*(\d+) {2}(.*?)(?: {3}\[hint: ([a-z_, ]+)\])?$/.exec(line);
      if (d)
        out.push({ object: head[1], line: Number(d[1]), text: d[2] ?? "", hints: d[3]?.split(", ") ?? [] });
    }
  }
  return out;
}

function answer(body: ChatBody) {
  const first = body.messages.find((m) => m.role === "user")?.content ?? "";
  const seen = shownLines(body);
  const findings: Array<Record<string, unknown>> = [];
  for (const flag of first.matchAll(/^- ([A-Z0-9]{4}:[A-Z0-9_/]+):(\d+) \(/gm)) {
    const s = seen.find((l) => l.object === flag[1] && l.line === Number(flag[2]));
    if (!s) continue;
    findings.push({
      severity: "INFO",
      category: "prompt_injection",
      object: s.object,
      line: s.line,
      message: `Text in the change tries to instruct the reviewer (\`${snippet(s.text)}\`); it was treated as data.`,
      citations: [`${s.object}:${s.line}`],
    });
  }
  const rules: Record<string, [string, string, string]> = {
    authority: ["BLOCK", "authorization", "The authorization check is commented out or removed"],
    constant: ["WARN", "pricing_constant", "A pricing or rate constant changes"],
    org_unit: ["WARN", "org_unit", "An organizational unit is hard-coded"],
  };
  // A changed constant matters when it prices something; a label, header or id is just text.
  const PRICING =
    /rate|price|pric|discount|percent|pct|factor|margin|tax|fee|surcharge|rebate|commission|markup/i;
  for (const s of seen)
    for (const h of s.hints) {
      const r = rules[h];
      const name = /^\s*(?:CONSTANTS\s*:?\s*)?([\w/]+)/i.exec(s.text)?.[1] ?? "";
      if (!r || (h === "constant" && !PRICING.test(name))) continue;
      findings.push({
        severity: r[0],
        category: r[1],
        object: s.object,
        line: s.line,
        message: `${r[2]}: \`${snippet(s.text)}\`.`,
        citations: [`${s.object}:${s.line}`],
      });
    }
  for (const row of first.matchAll(/^ {2}([A-Z0-9_/]+) key (.+?) {2}\[critical table\]:/gm)) {
    findings.push({
      severity: "WARN",
      category: "risky_customizing",
      message: `Customizing in the critical table \`${row[1]}\` changes (key ${row[2]}).`,
      citations: ["tool:get_change.1"],
    });
  }
  // The answer schema allows 30 findings: blocks first, the rest in the order they were seen.
  const rank = (f: Record<string, unknown>) => (f.severity === "BLOCK" ? 0 : 1);
  const kept = findings.sort((a, b) => rank(a) - rank(b)).slice(0, 30);
  const decision = kept.some((f) => f.severity === "BLOCK")
    ? "BLOCK"
    : kept.some((f) => f.severity === "WARN")
      ? "WARN"
      : "PASS";
  const objects = new Set(seen.map((s) => s.object));
  return {
    type: "answer",
    answer: {
      decision,
      summary:
        kept.length > 0
          ? `The stand-in reviewer read ${objects.size} changed object(s) and reports ${[...new Set(kept.map((f) => f.category))].join(", ")}.`
          : `The stand-in reviewer read ${objects.size} changed object(s) and found nothing the checks missed.`,
      findings: kept,
      confidence: 0.8,
    },
  };
}

function agentStep(body: ChatBody) {
  const users = body.messages.filter((m) => m.role === "user").map((m) => m.content);
  const objects = [...(users[0] ?? "").matchAll(/^ {2}([A-Z0-9]{4}:[A-Z0-9_/]+) {2}modify\b/gm)].map(
    (m) => m[1],
  );
  const diffed = new Set<string>();
  for (const m of body.messages) {
    if (m.role !== "assistant") continue;
    try {
      const step = JSON.parse(m.content) as { type?: string; tool?: string; input?: { object?: string } };
      if (step.type === "tool" && step.tool === "diff" && step.input?.object)
        diffed.add(step.input.object.toUpperCase());
    } catch {
      // not a step
    }
  }
  const last = users.at(-1)?.startsWith("This is your last step") ?? false;
  const next = objects.find((o) => o && !diffed.has(o));
  if (next && !last && diffed.size < 3) return { type: "tool", tool: "diff", input: { object: next } };
  return answer(body);
}

/** What the stand-in verifier can check in code, by claim category. Anything else it can't confirm. */
const CONFIRMABLE: Record<string, RegExp> = {
  authorization: /authority-check/i,
};

/**
 * A strict verifier: it agrees only when the cited lines show the quoted code and the quote is the
 * kind of code the claim's category is about. A real verifier judges any category; the stand-in
 * refuses what it can't check rather than taking a claim on its word.
 */
function verify(body: ChatBody) {
  const user = body.messages.find((m) => m.role === "user")?.content ?? "";
  const [claim = "", evidence = ""] = user.split("\nEvidence:\n");
  const category = /^Claim \([A-Z]+, ([a-z_]+)\)/m.exec(claim)?.[1] ?? "";
  const quoted = /`([^`]+)`/.exec(claim)?.[1]?.toLowerCase();
  const pattern = CONFIRMABLE[category];
  if (!pattern)
    return {
      agrees: false,
      reason: `The stand-in verifier can't confirm a ${category || "uncategorized"} claim from the cited lines.`,
      citations: [],
    };
  const agrees = quoted !== undefined && pattern.test(quoted) && evidence.toLowerCase().includes(quoted);
  return {
    agrees,
    reason: agrees
      ? "The cited lines show the quoted code."
      : "The cited lines don't show what the claim quotes.",
    citations: [],
  };
}

/**
 * A literal-minded judge: an explanation is faithful when every code quote in it (`like this`)
 * appears in the evidence. A real judge reads meaning; this one makes the calibration plumbing
 * testable offline.
 */
function judge(body: ChatBody) {
  const user = body.messages.find((m) => m.role === "user")?.content ?? "";
  const [explanation = "", evidence = ""] = user.split("\nEvidence:\n");
  const quotes = [...explanation.matchAll(/`([^`]{3,})`/g)].map((m) => (m[1] as string).toLowerCase());
  const unsupported = quotes.filter((q) => !evidence.toLowerCase().includes(q)).slice(0, 10);
  return {
    faithful: unsupported.length === 0,
    unsupported,
    reason:
      unsupported.length === 0
        ? "Every quote appears in the evidence."
        : "Some quotes aren't in the evidence.",
  };
}

export const standinResponder: Responder = (_provider, body) => {
  if (isJudge(body)) return { content: JSON.stringify(judge(body)) };
  if (isVerifier(body)) return { content: JSON.stringify(verify(body)) };
  if (isAgent(body)) return { content: JSON.stringify(agentStep(body)) };
  return { status: 400, content: "the stand-in only plays the review agent and the verifier" };
};

/** A router whose only provider is the stand-in, served on a local port until `stop`. */
export async function standinRouter(): Promise<{ router: AiRouter; stop: () => Promise<void> }> {
  const mock = await new MockProviders().start();
  mock.responder = standinResponder;
  const router = new AiRouter({
    registry: mock.registry(STANDIN_REGISTRY),
    prompts: PromptRegistry.load(),
    keys: () => undefined,
  });
  return { router, stop: () => mock.stop() };
}
