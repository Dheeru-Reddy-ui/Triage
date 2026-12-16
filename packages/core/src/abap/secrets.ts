import type { Stmt, Tok } from "./parse";

/**
 * Hard-coded credential detection (code rule "secret"). Finds credentials in literals assigned to
 * credential-like names, credentials split across literals or variables, and values that are
 * credentials by their shape (keys, tokens, basic auth, URLs with passwords, base64 and hex
 * encodings of user:password). Messages never contain the value.
 */

export interface SecretHit {
  line: number;
  kind: string;
  /** Hash of the value, so the same secret in the old version is recognised as pre-existing. */
  valueHash: string;
}

const SUSPICIOUS_NAME =
  /(PASS(WORD|WD|PHRASE)?|PWD|SECRET|TOKEN|API_?KEY|APIKEY|ACCESS_?KEY|PRIVATE_?KEY|CLIENT_?SECRET|CREDENTIAL|CREDS?\b|AUTH(ORIZATION)?|BEARER|SAS_?KEY|CONN(ECTION)?_?STR)/;
const NON_SECRET_SUFFIX =
  /_(FIELD|FIELDNAME|FNAME|NAME|LABEL|TEXT|TXT|MSG|MESSAGE|PARAM|HEADER|TYPE|LEN|LENGTH|EXPIRY|EXPIRES|URL|ENDPOINT|PATH|STATUS|COUNT|ID)$/;
const PLACEHOLDERS = new Set(["", "*", "X", "-", "NONE", "NULL", "N/A", "NA", "TODO", "TBD", "DUMMY"]);
const NON_SECRET_VALUES =
  /^(BEARER|BASIC|FETCH|X-CSRF-TOKEN|AUTHORIZATION|APPLICATION\/JSON|TEXT\/PLAIN|TRUE|FALSE)$/i;

const STRONG: Array<[string, RegExp]> = [
  ["aws_access_key", /AKIA[0-9A-Z]{16}/],
  ["private_key", /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ["jwt", /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/],
  ["github_token", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ["slack_token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["api_key", /\bsk-[A-Za-z0-9]{20,}/],
  ["google_api_key", /\bAIza[0-9A-Za-z_-]{35}/],
  ["url_credentials", /[a-z][a-z0-9+.-]*:\/\/[^/\s:@'`|]+:[^/\s@'`|]+@/i],
  ["connection_password", /(?:^|;|\s)(?:password|pwd)\s*=\s*[^;\s'`]{3,}/i],
  ["bearer_token", /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/],
];

function printableRatio(s: string): number {
  if (s.length === 0) return 0;
  let p = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (c >= 32 && c < 127) p++;
  }
  return p / s.length;
}

function looksLikeCredentialText(s: string): boolean {
  if (printableRatio(s) < 0.95 || s.length < 5) return false;
  if (/^[^\s:]{2,}:[^\s:]{3,}$/.test(s)) return true; // user:password
  return /pass|pwd|secret|token|key=|apikey/i.test(s);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 to latin1 text, without Node or DOM globals (core stays platform-neutral). */
export function decodeBase64(s: string): string | undefined {
  const b = s.replace(/^Basic\s+/i, "").trim();
  if (b.length < 12 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b) || b.length % 4 !== 0) return undefined;
  let bits = 0;
  let acc = 0;
  let out = "";
  for (const ch of b.replace(/=+$/, "")) {
    acc = (acc << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((acc >> bits) & 255);
    }
  }
  return out;
}

function decodeHex(s: string): string | undefined {
  const h = s.trim();
  if (h.length < 16 || h.length % 2 !== 0 || !/^[0-9A-Fa-f]+$/.test(h)) return undefined;
  let out = "";
  for (let i = 0; i < h.length; i += 2) out += String.fromCharCode(Number.parseInt(h.slice(i, i + 2), 16));
  return out;
}

/** Why a value is a credential by its shape alone, or undefined. */
export function credentialShape(value: string): string | undefined {
  for (const [kind, re] of STRONG) if (re.test(value)) return kind;
  const b64 = decodeBase64(value.replace(/^Basic\s+/i, ""));
  if (b64 !== undefined && looksLikeCredentialText(b64))
    return /^Basic\s/i.test(value) ? "basic_auth" : "base64_credential";
  const hex = decodeHex(value);
  if (hex !== undefined && looksLikeCredentialText(hex)) return "hex_credential";
  return undefined;
}

function isSecretValueForName(name: string, value: string): boolean {
  const v = value.trim();
  if (PLACEHOLDERS.has(v.toUpperCase()) || v.length < 4) return false;
  if (NON_SECRET_VALUES.test(v)) return false;
  if (/^[A-Z][A-Z0-9_-]*$/.test(v)) return false; // a field or parameter name, not a value
  if (v.split(/\s+/).length >= 3) return false; // a sentence, e.g. a label
  if (/^<.*>$|^\{.*\}$|^\$\{.*\}$/.test(v)) return false;
  if (v.toUpperCase() === name.toUpperCase()) return false;
  return true;
}

export function isSuspiciousName(name: string): boolean {
  const n = name.toUpperCase().replace(/^<|>$/g, "");
  return SUSPICIOUS_NAME.test(n) && !NON_SECRET_SUFFIX.test(n);
}

function literalText(t: Tok): string {
  if (t.kind === "string") return t.str.slice(1, -1).replace(/''/g, "'").replace(/``/g, "`");
  // string template pieces: |abc{ , }def{ , }ghi|
  return t.str.replace(/^[|}]/, "").replace(/[{|]$/, "");
}

function hashValue(v: string): string {
  let h = 2166136261;
  for (let i = 0; i < v.length; i++) h = Math.imul(h ^ v.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** Target variable of an assignment-like statement and the tokens of its value. */
function assignment(s: Stmt): { target?: string; value: Tok[] } {
  const T = s.tokens;
  if (s.kind === "Concatenate") {
    const into = T.findIndex((t) => t.upper === "INTO");
    return {
      target: into >= 0 ? T[into + 1]?.upper : undefined,
      value: T.slice(1, into >= 0 ? into : T.length),
    };
  }
  if (s.kind === "Data" || s.kind === "Constant" || s.kind === "Static" || s.kind === "Parameter") {
    const vi = T.findIndex((t) => t.upper === "VALUE" || t.upper === "DEFAULT");
    return { target: T[1]?.upper, value: vi >= 0 ? T.slice(vi + 1) : [] };
  }
  const eq = T.findIndex((t) => t.str === "=" || t.str === "&&=");
  if (eq > 0 && eq <= 4) {
    const head = T.slice(0, eq);
    const target = head.find((t) => t.kind === "id" && t.upper !== "DATA" && t.upper !== "FINAL")?.upper;
    return { target, value: T.slice(eq + 1) };
  }
  return { value: [] };
}

/** The comment part of a source line: a full-line `*` comment or what follows an unquoted `"`. */
export function commentOf(line: string): string | undefined {
  if (line.startsWith("*")) return line.slice(1);
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quote) {
      if (ch === quote) quote = undefined;
    } else if (ch === "'" || ch === "`" || ch === "|") quote = ch;
    else if (ch === '"') return line.slice(i + 1);
  }
  return undefined;
}

const COMMENT_CREDENTIAL =
  /\b(?:pass(?:word|wd|phrase)?|pwd|kennwort|secret|api[ _-]?key|access[ _-]?key|token)\b\s*[:=]\s*([^\s,;'"`]{6,})/i;

/** A value written after `password:` in a comment, when it looks like a real secret, not a placeholder. */
function commentCredential(comment: string): string | undefined {
  const v = COMMENT_CREDENTIAL.exec(comment)?.[1]?.replace(/[.)]+$/, "");
  if (!v || v.length < 6) return undefined;
  if (/^(\*+|x+|\.+|<.*>|\$\{.*\}|\{.*\})$/i.test(v)) return undefined;
  // A secret mixes letters with digits or symbols; a word ("required", "STRUST") does not.
  return /[A-Za-z]/.test(v) && /[\d\W_]/.test(v) ? v : undefined;
}

/**
 * @param lines the source lines, for credentials written into comments (found by set A, A-080)
 */
export function scanSecrets(stmts: readonly Stmt[], lines: readonly string[] = []): SecretHit[] {
  const hits: SecretHit[] = [];
  const seen = new Set<string>();
  const known = new Map<string, string>(); // variable -> literal value it holds
  const knownRow = new Map<string, number>(); // variable -> row of the literal
  const reported = new Set<string>(); // secret values already reported where they were written
  const push = (line: number, kind: string, value: string) => {
    reported.add(value);
    const valueHash = hashValue(value);
    const k = `${line}|${valueHash}`;
    if (seen.has(k)) return;
    seen.add(k);
    hits.push({ line, kind, valueHash });
  };

  for (const s of stmts) {
    const T = s.tokens;
    // 1. Any literal that is a credential by its shape.
    for (const t of T) {
      if (t.kind !== "string" && t.kind !== "template") continue;
      const v = literalText(t);
      const shape = credentialShape(v);
      if (shape) push(t.row, shape, v);
    }
    // 2. Named parameters in calls: iv_password = 'x', or a variable holding a literal (set A, A-069).
    for (let i = 0; i + 2 < T.length; i++) {
      const a = T[i] as Tok;
      if (a.kind !== "id" || T[i + 1]?.str !== "=" || i === 0 || !isSuspiciousName(a.upper)) continue;
      const b = T[i + 2] as Tok;
      if (b.kind === "string" || b.kind === "template") {
        const v = literalText(b);
        if (isSecretValueForName(a.upper, v)) push(a.row, "named_parameter", v);
      } else if (b.kind === "id" && known.has(b.upper)) {
        const v = known.get(b.upper) as string;
        if (!reported.has(v) && isSecretValueForName(a.upper, v))
          push(knownRow.get(b.upper) ?? a.row, "literal_into_credential_parameter", v);
      }
    }
    // 3. Assignments, joined literals and values carried through variables.
    const { target, value } = assignment(s);
    if (!target) continue;
    const parts: string[] = [];
    let composite = value.length > 0;
    let reusesReported = false;
    for (const t of value) {
      if (t.kind === "string" || t.kind === "template") parts.push(literalText(t));
      else if (t.kind === "id" && known.has(t.upper)) {
        const v = known.get(t.upper) as string;
        if (reported.has(v)) reusesReported = true;
        parts.push(v);
      } else if (
        t.str === "&&" ||
        t.kind === "punct" ||
        t.upper === "SEPARATED" ||
        t.upper === "BY" ||
        t.upper === "RESPECTING" ||
        t.upper === "BLANKS"
      )
        continue;
      else if (t.kind === "id" && /^(CONV|STRING|#|\(|\))$/.test(t.upper)) continue;
      else composite = false;
    }
    const joined = parts.join("");
    if (composite && parts.length > 0) {
      known.set(target, joined);
      knownRow.set(target, s.row);
    } else known.delete(target);
    // A literal passed through a function into a credential name: lv_token = reverse( '...' ) (set A, A-074).
    if (!composite && isSuspiciousName(target)) {
      for (const t of value)
        if ((t.kind === "string" || t.kind === "template") && isSecretValueForName(target, literalText(t)))
          push(t.row, "literal_in_expression", literalText(t));
      continue;
    }
    // A value built from a secret already reported where it was written adds no new finding.
    if (!composite || parts.length === 0 || reusesReported) continue;
    const shape = credentialShape(joined);
    if (shape) push(s.row, parts.length > 1 ? `split_${shape}` : shape, joined);
    else if (isSuspiciousName(target) && isSecretValueForName(target, joined))
      push(s.row, parts.length > 1 ? "split_literal" : "literal", joined);
  }
  lines.forEach((line, i) => {
    const comment = commentOf(line);
    const v = comment === undefined ? undefined : commentCredential(comment);
    if (v) push(i + 1, "comment_credential", v);
  });
  return hits;
}
