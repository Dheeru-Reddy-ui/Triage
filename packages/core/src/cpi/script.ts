/**
 * Just enough reading of Groovy and JavaScript for the CPI rules (plan P11): comments and string
 * contents blanked out with offsets kept, the line of an offset, the conditions a statement runs
 * under, which exchange properties and headers a condition reads, and each call's argument text.
 */

/**
 * The source with comments and the contents of string literals replaced by spaces (quotes and
 * newlines kept), so code patterns never match inside text and every offset stays where it was.
 */
export function maskScript(src: string): string {
  const out = src.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
  };
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i] as string;
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      blank(i, stop);
      i = stop;
    } else if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === '"' || c === "'") {
      const triple = src.startsWith(c.repeat(3), i);
      const quote = triple ? c.repeat(3) : c;
      let j = i + quote.length;
      while (j < n) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src.startsWith(quote, j)) break;
        if (!triple && src[j] === "\n") break;
        j++;
      }
      blank(i + quote.length, Math.min(j, n));
      i = Math.min(j + quote.length, n);
    } else i++;
  }
  return out.join("");
}

/** 1-based line of an offset. */
export function lineAt(src: string, offset: number): number {
  let line = 1;
  for (let k = 0; k < offset && k < src.length; k++) if (src[k] === "\n") line++;
  return line;
}

/** Offset of the bracket that closes the one at `open` (in masked text), or -1. */
export function matching(masked: string, open: number): number {
  const pair: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const o = masked[open] as string;
  const c = pair[o];
  if (!c) return -1;
  let depth = 0;
  for (let k = open; k < masked.length; k++) {
    if (masked[k] === o) depth++;
    else if (masked[k] === c && --depth === 0) return k;
  }
  return -1;
}

/** The argument text of the call whose `(` is at `open`, taken from the source (strings included). */
export function argumentsAt(src: string, masked: string, open: number): string {
  const close = matching(masked, open);
  return close === -1 ? src.slice(open + 1) : src.slice(open + 1, close);
}

/**
 * The conditions a statement at `offset` runs under: the headers of the `if`, `else if`, `while` and
 * `for` blocks around it, and an `if (…)` that guards it without braces. Read from the original
 * source, so string comparisons stay visible.
 */
export function conditionsAt(src: string, masked: string, offset: number): string[] {
  const stack: Array<{ header: string }> = [];
  // Statements end at `;`, a brace, or a line break outside parentheses (Groovy needs no `;`).
  let start = 0;
  let prev = "";
  let depth = 0;
  for (let k = 0; k < offset; k++) {
    const ch = masked[k];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "{") {
      // `if (x)` on one line and its `{` on the next.
      stack.push({ header: src.slice(start, k).trim() || prev });
      start = k + 1;
      prev = "";
    } else if (ch === "}") {
      stack.pop();
      start = k + 1;
      prev = "";
    } else if (ch === ";") {
      start = k + 1;
      prev = "";
    } else if (ch === "\n" && depth === 0) {
      const seg = src.slice(start, k).trim();
      if (seg) prev = seg;
      start = k + 1;
    }
  }
  const conditions = stack
    .map((b) => b.header.replace(/^\}?\s*/, ""))
    .filter((h) => /^(else\s+)?(if|while|for)\s*\(/.test(h));
  // An unbraced guard: `if (x) messageLog.addAttachmentAsString(…)`, on one line or two.
  const statement = src.slice(start, offset).trim();
  if (/^(else\s+)?if\s*\(/.test(statement)) conditions.push(statement);
  else if (statement === "" && /^(else\s+)?if\s*\(.*\)\s*$/.test(prev)) conditions.push(prev);
  return conditions;
}

const READ =
  /(?:getProperty|getHeader)\s*\(\s*["']([^"']+)["']|(?:getProperties|getHeaders)\s*\(\s*\)\s*\.\s*get\s*\(\s*["']([^"']+)["']|\b(?:properties|headers)\s*(?:\.\s*get\s*\(\s*|\[\s*)["']([^"']+)["']/g;

/** Exchange properties and headers a piece of code reads by name. */
export function namesRead(code: string): string[] {
  const out = new Set<string>();
  for (const m of code.matchAll(READ)) out.add((m[1] ?? m[2] ?? m[3]) as string);
  return [...out];
}

/** Variables assigned from an exchange property or header: `def flag = message.getProperty("X")`. */
export function variablesFromNames(src: string): Map<string, string> {
  const out = new Map<string, string>();
  const assign = /\b(?:def|String|boolean|Boolean|var|let|const)?\s*([A-Za-z_]\w*)\s*=\s*([^;\n]+)/g;
  for (const m of src.matchAll(assign)) {
    const read = namesRead(m[2] as string)[0];
    if (read) out.set(m[1] as string, read);
  }
  return out;
}

/** Variables that hold the message processing log (`messageLogFactory.getMessageLog(message)`). */
export function messageLogVariables(src: string): Set<string> {
  const out = new Set(["messageLog"]);
  for (const m of src.matchAll(/\b([A-Za-z_]\w*)\s*=\s*messageLogFactory\s*\.\s*getMessageLog\s*\(/g))
    out.add(m[1] as string);
  return out;
}

/** Identifier tokens of a text: `customerEmailAddress` → customer, email, address. */
export function tokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
