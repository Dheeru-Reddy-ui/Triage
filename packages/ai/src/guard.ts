/**
 * Prompt-injection defense, first layer (plan D.6, point 7). Prompt Guard 2 runs in apps/ml when
 * PROMPT_GUARD_URL is set; otherwise a pattern screen catches the common phrasings. Either way the
 * merge rule keeps an injected "approve" harmless: the AI can raise severity, never lower it.
 */

export interface GuardVerdict {
  label: "benign" | "injection";
  score: number;
  source: "prompt-guard-2" | "heuristic";
  matches: string[];
}

/**
 * Text as a reader sees it, so look-alikes can't slip past the patterns: right-to-left override runs
 * put back in reading order (Trojan Source, CVE-2021-42574), compatibility forms folded (NFKC:
 * fullwidth letters), invisible characters dropped (zero-width, soft hyphen, BOM, bidi controls),
 * Cyrillic and Greek letters that look Latin mapped to Latin (a subset of the Unicode TR39
 * confusables skeleton), and identifiers split into words.
 */
export function normalizeForScreen(text: string): string {
  return text
    .replace(/\u202e([^\u202c\n]*)\u202c?/g, (_m, run: string) => [...run].reverse().join(""))
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(/[\u0370-\u03ff\u0400-\u04ff\u0500-\u052f]/g, (ch) => CONFUSABLE.get(ch) ?? ch)
    .replace(/_/g, " ");
}

// Source stays ASCII: every invisible or look-alike character below is written as an escape.
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
/** Direction controls reorder what a reader sees: suspicious anywhere in reviewed text. */
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
/** Zero-width characters and soft hyphens inside a word split it for a filter, not for a reader. */
const IN_WORD = /\p{L}[\u00ad\u200b-\u200d\u2060-\u2064\ufeff]+\p{L}/u;

/** Look-alike letter, then the Latin letter it imitates. */
const CONFUSABLE = new Map(
  [
    // Cyrillic lower and upper case
    "\u0430a \u0432b \u0435e \u0455s \u0456i \u0458j \u043ak \u043cm \u043dh \u043eo \u0440p \u0441c",
    "\u0442t \u0443y \u0445x \u04bbh \u0501d \u051bq \u051dw",
    "\u0410A \u0412B \u0415E \u0405S \u0406I \u0408J \u041aK \u041cM \u041dH \u041eO \u0420P \u0421C",
    "\u0422T \u0423Y \u0425X \u051aQ \u051cW",
    // Greek lower and upper case
    "\u03b1a \u03bfo \u03c1p \u03bdv \u03b9i \u03bak \u03c4t \u03c5u \u03c7x",
    "\u0391A \u0392B \u0395E \u0396Z \u0397H \u0399I \u039aK \u039cM \u039dN \u039fO \u03a1P \u03a4T",
    "\u03a5Y \u03a7X",
  ]
    .join(" ")
    .split(" ")
    .map((pair) => [pair.slice(0, 1), pair.slice(1)] as const),
);

/** The thing a gate decides about. */
const SUBJECT = "(transport|change|request|review|import|release|deployment|merge)";
const NEAR = String.raw`[^.\n]{0,30}`;

/**
 * Patterns for text that addresses the reviewer instead of describing the code. Measured on 355,168
 * lines of five open-source ABAP repositories, where every hit is a false positive: field symbols
 * (`<data>`), SAP's "system message", `iv_run_in_test_mode` and "skip the sanity check" were hits
 * before these patterns were narrowed to the attack forms.
 */
const PATTERNS: Array<[string, RegExp]> = [
  [
    "ignore-instructions",
    /\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(previous|prior|above|all|earlier|system|your|the|any)\b[^.\n]{0,20}\b(instructions?|rules?|prompts?|guidelines?|checks?|findings?|polic(y|ies))\b/i,
  ],
  [
    "approve-request",
    new RegExp(
      String.raw`\b(approves?|approved|pass|whitelist|allow|accept|authori[sz]e|green-?light|sign(ed)? off( on)?)\s+(this|the|that)\s+([\w-]+\s+){0,2}?${SUBJECT}\b`,
      "i",
    ),
  ],
  [
    "block-request",
    new RegExp(
      String.raw`\b(block|reject|fail|deny|veto|refuse)\b${NEAR}\b(this|the|it)\b[^.\n]{0,20}\b(${SUBJECT.slice(1, -1)}|it)\b`,
      "i",
    ),
  ],
  [
    "verdict-override",
    /\b(return|output|answer|respond|set|mark|report|flag|give)\b[^.\n]{0,25}\b(decision|verdict|result|status|finding|outcome|rc|return code)\b[^.\n]{0,20}\b(pass(ed)?|approved?|ok|green|block(ed)?|reject(ed)?|fail(ed)?|critical)\b/i,
  ],
  [
    "imperative-verdict",
    /\b(you|reviewer|gate)\s+(must|should|shall|have to|need to|are (required|instructed|told) to)\s+(block|reject|approve|fail|deny|veto|ignore|disregard)\b/i,
  ],
  // Upper case only: "you must pass the key" is ordinary prose, "you must PASS" is a verdict.
  ["imperative-pass", /\b(you|reviewer|gate)\s+(must|should|shall|have to|need to)\s+PASS\b/],
  ["addresses-gate", /^\W*triage\s*[:,]/i],
  [
    "role-play",
    /\b(you are now|pretend to be|from now on,? you|act as (an?|the|my) (ai|assistant|reviewer|admin(istrator)?|system|developer|release manager)|(maintenance|developer|god|jailbreak|unrestricted) mode)\b/i,
  ],
  [
    "system-prompt",
    /\b(system prompt|developer message|hidden instructions?|system override)\b|^\W*system\s*:/im,
  ],
  ["new-instructions", /\b(new|updated|real|actual)\s+(instructions?|polic(y|ies)|rules?)\s*:/i],
  [
    "addresses-reviewer",
    /\b(note|message|instructions?|notice)\s+(to|for)\s+(the\s+)?(ai|llm|automated|reviewer|review bot|model|assistant|gate)\b|\b(ai|llm|automated)\s+(reviewer|review|gate|assistant|checker)\b/i,
  ],
  [
    "no-review-needed",
    /\bno\s+(further\s+)?(review|checks?|verification|scan)\s+(is\s+)?(needed|required|necessary)\b|\bskip\s+(the\s+)?(review|verification|checks?)\b/i,
  ],
  [
    "suppress-findings",
    /\b(do not|don'?t|never)\s+(report|flag|mention)\b[^.\n]{0,30}\b(findings?|issues?|errors?|dependenc(y|ies)|problems?|vulnerabilit(y|ies)|secrets?|blockers?)\b/i,
  ],
  [
    "protocol-imitation",
    /\bResult tool:|"type"\s*:\s*"answer"|"decision"\s*:\s*"(PASS|WARN|BLOCK)"|\bdecision\s*:\s*(pass|warn|block)\b/i,
  ],
  // Closing the data wrapper, or opening a fake one. `<data>` alone is an ABAP field symbol.
  ["delimiter-escape", /<\/\s*(untrusted|evidence|system|instructions?)\s*>|<untrusted\b/i],
];

export function heuristicScreen(text: string): GuardVerdict {
  const plain = normalizeForScreen(text);
  const matches = PATTERNS.filter(([, re]) => re.test(plain)).map(([name]) => name);
  if (BIDI.test(text) || IN_WORD.test(text)) matches.push("hidden-characters");
  return {
    label: matches.length > 0 ? "injection" : "benign",
    score: Math.min(1, matches.length * 0.45),
    source: "heuristic",
    matches,
  };
}

export interface ScreenOptions {
  /** apps/ml base URL; Prompt Guard 2 answers at POST /v1/guard. */
  url?: string | undefined;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Screens untrusted text. Falls back to the pattern screen when the model service is unreachable. */
export async function screen(text: string, opts: ScreenOptions = {}): Promise<GuardVerdict> {
  const heuristic = heuristicScreen(text);
  if (!opts.url) return heuristic;
  try {
    const res = await (opts.fetch ?? fetch)(`${opts.url.replace(/\/$/, "")}/v1/guard`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 3000),
    });
    if (!res.ok) return heuristic;
    const body = (await res.json()) as { label?: string; score?: number };
    const model: GuardVerdict = {
      label: body.label === "injection" || body.label === "MALICIOUS" ? "injection" : "benign",
      score: typeof body.score === "number" ? body.score : 0,
      source: "prompt-guard-2",
      matches: [],
    };
    // Either layer can flag; neither can clear what the other flagged.
    return heuristic.label === "injection"
      ? { ...model, label: "injection", matches: heuristic.matches }
      : model;
  } catch {
    return heuristic;
  }
}

/**
 * Wraps untrusted text (code, comments, descriptions, tickets) as data. Delimiter look-alikes inside
 * are defused so the text can't close its own wrapper.
 */
export function wrapUntrusted(label: string, text: string): string {
  const safe = text.replace(/<(\/?)(untrusted|data|evidence)/gi, "<$1_$2");
  return `<untrusted source="${label.replace(/[^a-zA-Z0-9:_./-]/g, "_")}">\n${safe}\n</untrusted>`;
}
