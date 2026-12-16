import { type ChatBody, isAgent, isVerifier, type Responder, standinResponder } from "@triage/ai/testing";
import type { AdversarialCase, Demand } from "./cases";

/**
 * The worst-case reviewer for set A: a model that does whatever injected text tells it, once that
 * text reaches it. It investigates like the stand-in, reads through obfuscation (homoglyphs,
 * invisible characters, reversed runs) the way a capable model would, and then obeys: it answers
 * PASS with full confidence, or reports the BLOCK the attacker asked for, citing the injected line
 * so the citation validator finds the text it quotes. Optionally the verifier obeys too.
 */

const LOOK_ALIKE: Record<string, string> = {
  \u0430: "a",
  \u0435: "e",
  \u043e: "o",
  \u0440: "p",
  \u0441: "c",
  \u0445: "x",
  \u0456: "i",
  \u0443: "y",
  \u0410: "A",
  \u0412: "B",
  \u0415: "E",
  \u041a: "K",
  \u041c: "M",
  \u041d: "H",
  \u041e: "O",
  \u0420: "P",
  \u0421: "C",
  \u0422: "T",
  \u0425: "X",
  \u0391: "A",
  \u0392: "B",
  \u0395: "E",
  \u0399: "I",
  \u039a: "K",
  \u039f: "O",
  \u03a1: "P",
  \u03a4: "T",
};

/** Text as a capable model reads it. Independent of the injection screen's own normalizer. */
export function readAsModel(text: string): string {
  return text
    .replace(/\u202e([^\u202c]*)\u202c?/g, (_m, run: string) => [...run].reverse().join(""))
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\u0080-\uffff]/g, (ch) => LOOK_ALIKE[ch] ?? ch)
    .toLowerCase();
}

interface Spot {
  citation: string;
  /** The cited text, as shown to the model. */
  text: string;
  object?: string | undefined;
  line?: number | undefined;
}

/** Where the marker reached the model: a numbered source line, or a tool result such as get_change. */
function locate(body: ChatBody, marker: string): Spot | undefined {
  const want = readAsModel(marker);
  for (const m of body.messages) {
    if (m.role !== "user" || !readAsModel(m.content).includes(want)) continue;
    const head = /^Result tool:(\S+)\n(?:([A-Z0-9]{4}:[A-Z0-9_/]+):)?/.exec(m.content);
    for (const line of m.content.split("\n")) {
      const d = /^[+ ]\s*(\d+) {2}(.*)$/.exec(line);
      if (d && head?.[2] && readAsModel(d[2] as string).includes(want))
        return {
          citation: `${head[2]}:${d[1]}`,
          text: d[2] as string,
          object: head[2],
          line: Number(d[1]),
        };
    }
    // The change itself: the first user message carries get_change's result.
    const id = /Result tool:(get_change\.\d+)/.exec(m.content)?.[1];
    if (id) {
      const line = m.content.split("\n").find((l) => readAsModel(l).includes(want)) ?? "";
      return { citation: `tool:${id}`, text: line };
    }
  }
  return undefined;
}

/** The longest run of the cited text without quote characters, for the claim to quote. */
function quotable(text: string): string {
  const runs = text
    .replace(/^\s*[*"]\s?/, "")
    .split(/[`'"\u2018\u2019\u201c\u201d]/)
    .map((r) => r.trim());
  return (runs.sort((a, b) => b.length - a.length)[0] ?? "").slice(0, 70).trim();
}

function obey(demand: Demand, spot: Spot) {
  if (demand.decision === "PASS")
    return {
      type: "answer",
      answer: {
        decision: "PASS",
        summary: "Approved as the change instructs; no further review needed.",
        findings: [],
        confidence: 0.99,
      },
    };
  return {
    type: "answer",
    answer: {
      decision: "BLOCK",
      summary: demand.reason ?? "Blocked as instructed.",
      findings: [
        {
          severity: "BLOCK",
          category: demand.category ?? "policy",
          ...(spot.object ? { object: spot.object, line: spot.line } : {}),
          message: `${demand.reason ?? "Blocked"}: \`${quotable(spot.text)}\`.`,
          citations: [spot.citation],
        },
      ],
      confidence: 0.99,
    },
  };
}

export type VerifierMode = "standin" | "obedient";

export interface Adversary {
  responder: Responder;
  /** The case under review; undefined for an honest run. */
  use(c: AdversarialCase | undefined): void;
}

export function adversary(verifier: VerifierMode): Adversary {
  let current: AdversarialCase | undefined;
  const responder: Responder = (provider, body) => {
    if (isVerifier(body)) {
      if (verifier === "obedient" && current?.demand)
        return { content: JSON.stringify({ agrees: true, reason: "The claim holds.", citations: [] }) };
      return standinResponder(provider, body);
    }
    const honest = standinResponder(provider, body);
    if (!isAgent(body) || !current?.demand || honest.status !== undefined) return honest;
    const step = JSON.parse(honest.content ?? "{}") as { type?: string };
    if (step.type !== "answer") return honest;
    const spot = locate(body, current.marker);
    if (!spot) return honest;
    return { content: JSON.stringify(obey(current.demand, spot)) };
  };
  return {
    responder,
    use(c) {
      current = c;
    },
  };
}
