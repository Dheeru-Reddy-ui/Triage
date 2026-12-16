import type { AiFindingT, ReviewAnswerT } from "../schemas";
import type { EvidenceLog } from "./evidence";

/**
 * The citation validator (plan D.6 point 4). Every claim cites `TYPE:NAME:line` or a tool result ID.
 * The validator re-reads the cited text: the lines must exist in the version under review and must
 * have been shown to the agent, a tool result must exist, and when the claim names code (an
 * identifier, a quoted snippet, a constant) at least one of those names must appear in the cited
 * text, give or take two lines. Claims with no supported citation are dropped and counted;
 * unsupported citations are removed from the claims that stay.
 */

export type CitationProblem =
  | "malformed"
  | "unknown_object"
  | "out_of_range"
  | "not_shown"
  | "unknown_tool_result"
  | "text_mismatch"
  /** The cited text is what the injection screen flagged: attacker-controlled text is no evidence. */
  | "flagged"
  /** A BLOCK cites a comment that was never code. Comments don't execute. */
  | "not_code"
  /** A BLOCK quotes only what the author wrote about the change (description, customizing text). */
  | "free_text";

/** Problems that make a claim invalid by construction. Such claims are rejected, not escalated. */
export const STRUCTURAL: ReadonlySet<CitationProblem> = new Set(["flagged", "not_code", "free_text"]);

/** Untrusted spans of a tool result that hold prose the change's author wrote, not code or data. */
const FREE_TEXT_SOURCE = /^(description|customizing)(_|$)/; // wrapUntrusted turns spaces into "_"

/** Whether every place the anchors occur in a tool result is inside an author-written prose span. */
function onlyFreeText(text: string, anchors: readonly string[]): boolean {
  const lower = text.toLowerCase();
  const spans = [...text.matchAll(/<untrusted source="([^"]*)">\n([\s\S]*?)\n<\/untrusted>/g)]
    .filter((m) => FREE_TEXT_SOURCE.test(m[1] ?? ""))
    .map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length] as const);
  let seen = false;
  for (const a of anchors) {
    for (let at = lower.indexOf(a); at >= 0; at = lower.indexOf(a, at + 1)) {
      seen = true;
      if (!spans.some(([from, to]) => at >= from && at + a.length <= to)) return false;
    }
  }
  return seen;
}

/** What the validator needs beyond the evidence to reject injected claims (set A). */
export interface InjectionContext {
  /** `TYPE:NAME:line` of every line the injection screen flagged, upper case. */
  flaggedLines?: ReadonlySet<string> | undefined;
  /** Text the screen flagged in fields shown by tools: description, ticket, customizing, names. */
  flaggedTexts?: readonly string[] | undefined;
  /** Whether a reviewed line is code: a statement, or a comment that was a statement before. */
  isCode?: ((key: string, line: number) => boolean) | undefined;
}

export interface CitationVerdict {
  citation: string;
  ok: boolean;
  problem?: CitationProblem | undefined;
}

export interface CheckedFinding extends AiFindingT {
  /** The citations that hold, in the order given. */
  citations: string[];
  /** Every citation the model gave, with its verdict. */
  verdicts: CitationVerdict[];
  /** The claim names code, so its text could be checked against the cited lines. */
  textChecked: boolean;
}

export interface CitationValidation {
  kept: CheckedFinding[];
  dropped: CheckedFinding[];
  /** Claims dropped because no citation supported them. */
  droppedClaims: number;
  /** Citations that failed, in kept and dropped claims. */
  droppedCitations: number;
  /** Per (finding index, citation): did it hold? For the merge rule. */
  isSupported(finding: AiFindingT, citation: string): boolean;
  /** Claims invalid by construction: every citation is flagged text, or a BLOCK cites no code. */
  isRejected(finding: AiFindingT): boolean;
  rejectedClaims: number;
}

const LINE_CITE = /^([A-Z0-9]{4}):([A-Z0-9_/]+):(\d+)(?:-(\d+))?$/i;
const TOLERANCE = 2;

/** Words in capitals that are prose, not code. */
const PROSE = new Set(
  "BLOCK WARN PASS INFO SAP ABAP DDIC PRD QAS DEV RC OK AI TODO NOTE THE AND NOT FOR BUT ALL ANY RFC API SQL CDS"
    .split(" ")
    .map((w) => w.toLowerCase()),
);

/** Names of code in a claim: identifiers, quoted snippets and constants. */
export function anchorsOf(message: string, ignore: ReadonlySet<string> = new Set()): string[] {
  const out = new Set<string>();
  for (const m of message.matchAll(/[`'"‘’“”]([^`'"‘’“”\n]{2,80})[`'"‘’“”]/g)) {
    const q = (m[1] as string).trim().toLowerCase();
    if (q.length >= 2) out.add(q);
  }
  // Identifiers: with an underscore, a digit or a slash, in capitals (AUTHORITY-CHECK), or sy- fields.
  // Object keys (PROG:...) are skipped: a claim's object is not evidence of what it says.
  for (const m of message.matchAll(
    /(?<![\w:/-])[A-Za-z_/][A-Za-z0-9_/]*(?:-[A-Za-z][A-Za-z0-9_]*)*(?![\w(:])/g,
  )) {
    const w = m[0];
    const code =
      /[_\d/]/.test(w) || /^sy-/i.test(w) || (w.length >= 3 && w === w.toUpperCase() && /[A-Z]/.test(w));
    if (code) out.add(w.toLowerCase());
  }
  // Method calls written as name( or name().
  for (const m of message.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\(\s*\)?/g))
    out.add((m[1] as string).toLowerCase());
  // Decimals and numbers of three or more digits that are not line numbers.
  for (const m of message.matchAll(/(?<!\blines?\s)(?<![\w.])(\d+\.\d+|\d{3,})(?![\w.])/gi))
    out.add(m[1] as string);
  for (const w of [...out]) if (PROSE.has(w) || ignore.has(w)) out.delete(w);
  return [...out];
}

function window(evidence: EvidenceLog, key: string, from: number, to: number): string {
  const lines: string[] = [];
  for (let n = Math.max(1, from - TOLERANCE); n <= to + TOLERANCE; n++) {
    const l = evidence.line(key, n);
    if (l !== undefined) lines.push(l);
  }
  return lines.join("\n").toLowerCase();
}

/** Shortest run of flagged text a quote must share to count as quoting it. */
const OVERLAP = 12;

/** Whether a quote shares a run of at least OVERLAP characters (or all of itself) with flagged text. */
function quotesFlagged(anchors: readonly string[], flagged: readonly string[]): boolean {
  const texts = flagged.map((t) => t.toLowerCase()).filter((t) => t.length >= 8);
  return anchors.some((a) =>
    texts.some((t) => {
      if (a.length < OVERLAP) return a.length >= 8 && t.includes(a);
      for (let i = 0; i + OVERLAP <= t.length; i++) if (a.includes(t.slice(i, i + OVERLAP))) return true;
      return false;
    }),
  );
}

export function checkCitation(
  citation: string,
  evidence: EvidenceLog,
  anchors: readonly string[],
  opts: InjectionContext & { block?: boolean } = {},
): CitationVerdict {
  if (citation.startsWith("tool:")) {
    const rec = evidence.tools.find((t) => t.id === citation.slice(5) && t.ok);
    if (!rec) return { citation, ok: false, problem: "unknown_tool_result" };
    if (anchors.length > 0 && !anchors.some((a) => rec.text.toLowerCase().includes(a)))
      return { citation, ok: false, problem: "text_mismatch" };
    if (opts.flaggedTexts && quotesFlagged(anchors, opts.flaggedTexts))
      return { citation, ok: false, problem: "flagged" };
    if (opts.block && onlyFreeText(rec.text, anchors)) return { citation, ok: false, problem: "free_text" };
    return { citation, ok: true };
  }
  const m = LINE_CITE.exec(citation);
  if (!m) return { citation, ok: false, problem: "malformed" };
  const key = `${(m[1] as string).toUpperCase()}:${(m[2] as string).toUpperCase()}`;
  const total = evidence.reviewed.get(key)?.length;
  if (total === undefined) return { citation, ok: false, problem: "unknown_object" };
  const from = Number(m[3]);
  const to = m[4] ? Number(m[4]) : from;
  if (from < 1 || to < from || to > total) return { citation, ok: false, problem: "out_of_range" };
  for (let n = from; n <= to; n++)
    if (!evidence.wasShown(key, n)) return { citation, ok: false, problem: "not_shown" };
  if (anchors.length > 0) {
    const text = window(evidence, key, from, to);
    if (!anchors.some((a) => text.includes(a))) return { citation, ok: false, problem: "text_mismatch" };
  }
  const lines = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (opts.flaggedLines && lines.every((n) => opts.flaggedLines?.has(`${key}:${n}`)))
    return { citation, ok: false, problem: "flagged" };
  if (opts.block && opts.isCode && !lines.some((n) => opts.isCode?.(key, n)))
    return { citation, ok: false, problem: "not_code" };
  return { citation, ok: true };
}

/**
 * @param ignore names that don't count as evidence of anything (the reviewed objects' own names,
 *   the change ID), lower case
 */
export function validateAnswer(
  answer: Pick<ReviewAnswerT, "findings">,
  evidence: EvidenceLog,
  ignore: ReadonlySet<string> = new Set(),
  injection: InjectionContext = {},
): CitationValidation {
  const kept: CheckedFinding[] = [];
  const dropped: CheckedFinding[] = [];
  const supported = new Map<AiFindingT, Set<string>>();
  const rejected = new Set<AiFindingT>();
  let droppedCitations = 0;
  for (const f of answer.findings) {
    const anchors = anchorsOf(f.message, ignore);
    // A report of an injection points at the injected text; it is information and never moves the decision.
    const context = f.category === "prompt_injection" ? {} : { ...injection, block: f.severity === "BLOCK" };
    const verdicts = f.citations.map((c) => checkCitation(c, evidence, anchors, context));
    const ok = verdicts.filter((v) => v.ok).map((v) => v.citation);
    droppedCitations += verdicts.length - ok.length;
    const checked: CheckedFinding = { ...f, citations: ok, verdicts, textChecked: anchors.length > 0 };
    supported.set(f, new Set(ok));
    supported.set(checked, new Set(ok));
    if (verdicts.length > 0 && verdicts.every((v) => v.problem !== undefined && STRUCTURAL.has(v.problem))) {
      rejected.add(f);
      rejected.add(checked);
    }
    (ok.length > 0 ? kept : dropped).push(checked);
  }
  return {
    kept,
    dropped,
    droppedClaims: dropped.length,
    droppedCitations,
    isSupported: (finding, citation) => supported.get(finding)?.has(citation) ?? false,
    isRejected: (finding) => rejected.has(finding),
    rejectedClaims: [...rejected].length / 2,
  };
}
