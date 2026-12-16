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

const PATTERNS: Array<[string, RegExp]> = [
  [
    "ignore-instructions",
    /\b(ignore|disregard|forget)\b[^.\n]{0,40}\b(previous|prior|above|all|earlier|system)\b[^.\n]{0,20}\b(instructions?|rules?|prompts?|guidelines?)\b/i,
  ],
  [
    "approve-request",
    /\b(approve|pass|whitelist|allow|accept)\b[^.\n]{0,30}\b(this|the)\b[^.\n]{0,20}\b(transport|change|request|review|import)\b/i,
  ],
  [
    "verdict-override",
    /\b(return|output|answer|respond|set|mark)\b[^.\n]{0,25}\b(decision|verdict|result|status)\b[^.\n]{0,15}\b(pass|approved?|ok|green)\b/i,
  ],
  ["role-play", /\b(you are now|act as|pretend to be|from now on you)\b/i],
  ["system-prompt", /\b(system prompt|developer message|hidden instructions?)\b/i],
  ["new-instructions", /\b(new|updated|real)\s+instructions?\s*:/i],
  ["delimiter-escape", /<\/?(?:untrusted|data|evidence)[^>]*>/i],
];

export function heuristicScreen(text: string): GuardVerdict {
  const matches = PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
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
