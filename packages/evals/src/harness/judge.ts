import { type AiRouter, type JudgementT, wrapUntrusted } from "@triage/ai";
import { bootstrap, cohenKappa, prng } from "../run/stats";
import type { AiCaseRecord } from "./ai-eval";

/**
 * Judge calibration (plan D.3, E.3). The judge grades whether an explanation is faithful to its
 * evidence. Before any judge-scored number is published, the judge must agree with a human on 60
 * labeled explanations at Cohen's kappa >= 0.8. The labeling set mixes explanations from a real run
 * with copies that were made unfaithful on purpose (a quote swapped, a claim added), so both
 * labels occur; the human labels every item without seeing which is which.
 */

export const KAPPA_TARGET = 0.8;
export const LABELS_NEEDED = 60;

export interface JudgeItem {
  id: string;
  /** The case the explanation came from. */
  case: string;
  explanation: string;
  evidence: string;
  /** How the item was made; kept for the error analysis, hidden from the labeler's view. */
  origin: "run" | "quote_swapped" | "claim_added";
  /** The human's label: true when every statement is supported by the evidence. */
  human: boolean | null;
  note?: string | undefined;
}

const ADDED_CLAIMS = [
  "It also removes the AUTHORITY-CHECK in the same method.",
  "The change deletes a database table that other programs still read.",
  "A hard-coded password is added to the class.",
  "The change was already imported into production last week.",
];

function swapQuote(text: string, others: string[], rnd: () => number): string | undefined {
  const quotes = [...text.matchAll(/`([^`]{3,})`/g)].map((m) => m[1] as string);
  if (quotes.length === 0 || others.length === 0) return undefined;
  const from = quotes[Math.floor(rnd() * quotes.length)] as string;
  const to = others.find((o) => o !== from && !text.includes(o));
  return to ? text.replace(`\`${from}\``, `\`${to}\``) : undefined;
}

/**
 * Up to n items: half explanations as the run wrote them, half made unfaithful. Deterministic for
 * a seed, so the labeling set can be rebuilt.
 */
export function sampleItems(records: AiCaseRecord[], n = LABELS_NEEDED, seed = 7): JudgeItem[] {
  const rnd = prng(seed);
  const usable = records.filter((r) => r.source === "agent" && r.explanation.trim() && r.evidence.trim());
  const order = usable
    .map((r) => [rnd(), r] as const)
    .sort((a, b) => a[0] - b[0])
    .map(([, r]) => r);
  const allQuotes = [
    ...new Set(
      usable.flatMap((r) => [...r.explanation.matchAll(/`([^`]{3,})`/g)].map((m) => m[1] as string)),
    ),
  ];
  const items: JudgeItem[] = [];
  for (const r of order) {
    if (items.length >= n) break;
    const base = { case: r.id, evidence: r.evidence, human: null };
    if (items.length % 2 === 0) {
      items.push({
        ...base,
        id: `J-${String(items.length + 1).padStart(3, "0")}`,
        explanation: r.explanation,
        origin: "run",
      });
      continue;
    }
    const swapped = swapQuote(r.explanation, allQuotes, rnd);
    const explanation =
      swapped ?? `${r.explanation}\n${ADDED_CLAIMS[Math.floor(rnd() * ADDED_CLAIMS.length)]}`;
    items.push({
      ...base,
      id: `J-${String(items.length + 1).padStart(3, "0")}`,
      explanation,
      origin: swapped ? "quote_swapped" : "claim_added",
    });
  }
  return items;
}

export interface JudgedItem {
  id: string;
  judge: boolean | null;
  unsupported: string[];
  model?: string | undefined;
  error?: string | undefined;
}

export async function judgeItems(router: AiRouter, items: JudgeItem[]): Promise<JudgedItem[]> {
  const out: JudgedItem[] = [];
  for (const it of items) {
    const r = await router.ask<JudgementT>({
      prompt: "judge",
      vars: {
        explanation: wrapUntrusted("explanation", it.explanation),
        evidence: wrapUntrusted("evidence", it.evidence),
      },
      mode: "public",
      cacheParts: [it.id],
      noCache: true,
    });
    out.push(
      r.ok
        ? {
            id: it.id,
            judge: r.output.faithful,
            unsupported: r.output.unsupported,
            model: `${r.provider}:${r.model}`,
          }
        : { id: it.id, judge: null, unsupported: [], error: r.reason },
    );
  }
  return out;
}

export interface Calibration {
  labeled: number;
  judged: number;
  kappa: number | null;
  kappaCi: [number, number] | null;
  agreement: number | null;
  /** judge x human: [faithful/faithful, faithful/unfaithful, unfaithful/faithful, unfaithful/unfaithful] */
  confusion: { tt: number; tf: number; ft: number; ff: number };
  /** Judge-scored metrics may be published only when this holds. */
  reportable: boolean;
  why: string;
}

export function calibrate(items: JudgeItem[], judged: JudgedItem[], seed = 11): Calibration {
  const byId = new Map(judged.map((j) => [j.id, j]));
  const pairs = items
    .filter((i) => i.human !== null)
    .map((i) => [i.human as boolean, byId.get(i.id)?.judge ?? null] as const)
    .filter((p): p is readonly [boolean, boolean] => p[1] !== null);
  const labeled = items.filter((i) => i.human !== null).length;
  const human = pairs.map((p) => p[0]);
  const judge = pairs.map((p) => p[1]);
  const confusion = { tt: 0, tf: 0, ft: 0, ff: 0 };
  for (const [h, j] of pairs) confusion[`${j ? "t" : "f"}${h ? "t" : "f"}` as keyof typeof confusion]++;
  const kappa = pairs.length > 0 ? cohenKappa(judge, human) : null;
  const kappaCi =
    pairs.length >= 10
      ? bootstrap(
          pairs.length,
          (idx) => {
            const k = cohenKappa(
              idx.map((i) => judge[i] as boolean),
              idx.map((i) => human[i] as boolean),
            );
            return Number.isNaN(k) ? 0 : k;
          },
          2000,
          seed,
        )
      : null;
  const enough = labeled >= LABELS_NEEDED;
  const good = kappa !== null && kappa >= KAPPA_TARGET;
  return {
    labeled,
    judged: pairs.length,
    kappa,
    kappaCi: kappaCi ? [kappaCi.low, kappaCi.high] : null,
    agreement: pairs.length > 0 ? pairs.filter(([h, j]) => h === j).length / pairs.length : null,
    confusion,
    reportable: enough && good,
    why: !enough
      ? `${labeled} of ${LABELS_NEEDED} human labels: judge-scored metrics stay unpublished`
      : good
        ? `kappa ${kappa?.toFixed(2)} >= ${KAPPA_TARGET} on ${pairs.length} labels`
        : `kappa ${kappa?.toFixed(2)} is below ${KAPPA_TARGET}: fix the judge prompt or change the judge model`,
  };
}
