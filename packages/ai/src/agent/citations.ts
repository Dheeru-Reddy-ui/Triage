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
  "malformed" | "unknown_object" | "out_of_range" | "not_shown" | "unknown_tool_result" | "text_mismatch";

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

export function checkCitation(
  citation: string,
  evidence: EvidenceLog,
  anchors: readonly string[],
): CitationVerdict {
  if (citation.startsWith("tool:")) {
    const rec = evidence.tools.find((t) => t.id === citation.slice(5) && t.ok);
    if (!rec) return { citation, ok: false, problem: "unknown_tool_result" };
    if (anchors.length > 0 && !anchors.some((a) => rec.text.toLowerCase().includes(a)))
      return { citation, ok: false, problem: "text_mismatch" };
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
): CitationValidation {
  const kept: CheckedFinding[] = [];
  const dropped: CheckedFinding[] = [];
  const supported = new Map<AiFindingT, Set<string>>();
  let droppedCitations = 0;
  for (const f of answer.findings) {
    const anchors = anchorsOf(f.message, ignore);
    const verdicts = f.citations.map((c) => checkCitation(c, evidence, anchors));
    const ok = verdicts.filter((v) => v.ok).map((v) => v.citation);
    droppedCitations += verdicts.length - ok.length;
    const checked: CheckedFinding = { ...f, citations: ok, verdicts, textChecked: anchors.length > 0 };
    supported.set(f, new Set(ok));
    supported.set(checked, new Set(ok));
    (ok.length > 0 ? kept : dropped).push(checked);
  }
  return {
    kept,
    dropped,
    droppedClaims: dropped.length,
    droppedCitations,
    isSupported: (finding, citation) => supported.get(finding)?.has(citation) ?? false,
  };
}
