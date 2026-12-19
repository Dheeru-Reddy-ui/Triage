/** Rego's tokens. Newlines are tokens: they end a body's expressions. */

export type TokenKind = "ident" | "string" | "number" | "op" | "nl" | "eof";

export interface Token {
  kind: TokenKind;
  /** The identifier, operator, number's text or the string's decoded value. */
  value: string;
  line: number;
  col: number;
  /** Whitespace (or a comment, or a newline) came right before it. */
  space: boolean;
}

export interface Position {
  file: string;
  line: number;
  col: number;
}

export class RegoError extends Error {
  constructor(
    message: string,
    readonly at?: Position | undefined,
    readonly kind: "parse" | "compile" | "eval" = "eval",
  ) {
    super(at ? `${at.file}:${at.line}:${at.col}: ${message}` : message);
    this.name = "RegoError";
  }
  /** The message without its location. */
  get reason(): string {
    return this.at
      ? this.message.slice(`${this.at.file}:${this.at.line}:${this.at.col}: `.length)
      : this.message;
  }
}

const OPS = [
  ":=",
  "==",
  "!=",
  "<=",
  ">=",
  "<",
  ">",
  "=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&",
  "|",
  ".",
  ",",
  ";",
  ":",
  "[",
  "]",
  "{",
  "}",
  "(",
  ")",
];

const ESCAPES: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

export function lex(src: string, file: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let space = true;
  const fail = (msg: string, at = i): never => {
    throw new RegoError(msg, { file, line, col: at - lineStart + 1 }, "parse");
  };
  const push = (kind: TokenKind, value: string, start: number) => {
    out.push({ kind, value, line, col: start - lineStart + 1, space });
    space = false;
  };
  while (i < src.length) {
    const c = src[i] as string;
    if (c === "\n") {
      if (out.length > 0 && out[out.length - 1]?.kind !== "nl") push("nl", "\n", i);
      i++;
      line++;
      lineStart = i;
      space = true;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      space = true;
      continue;
    }
    if (c === "#") {
      while (i < src.length && src[i] !== "\n") i++;
      space = true;
      continue;
    }
    const start = i;
    if (/[A-Za-z_]/.test(c)) {
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i] as string)) i++;
      push("ident", src.slice(start, i), start);
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(src.slice(i));
      if (!m) fail("bad number");
      i += (m as RegExpExecArray)[0].length;
      if (i < src.length && /[A-Za-z_]/.test(src[i] as string)) fail("a number runs into a name");
      push("number", src.slice(start, i), start);
      continue;
    }
    if (c === '"') {
      let s = "";
      i++;
      for (;;) {
        if (i >= src.length || src[i] === "\n") fail("unterminated string", start);
        const d = src[i] as string;
        if (d === '"') break;
        if (d === "\\") {
          const e = src[i + 1] as string;
          if (e === "u") {
            const hex = src.slice(i + 2, i + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("bad \\u escape", i);
            s += String.fromCharCode(Number.parseInt(hex, 16));
            i += 6;
            continue;
          }
          const r = ESCAPES[e];
          if (r === undefined) fail(`bad escape \\${e}`, i);
          s += r;
          i += 2;
          continue;
        }
        s += d;
        i++;
      }
      i++;
      push("string", s, start);
      continue;
    }
    if (c === "`") {
      const end = src.indexOf("`", i + 1);
      if (end < 0) fail("unterminated raw string");
      const s = src.slice(i + 1, end);
      push("string", s, start);
      for (const ch of s)
        if (ch === "\n") {
          line++;
        }
      const lastNl = s.lastIndexOf("\n");
      if (lastNl >= 0) lineStart = i + 1 + lastNl + 1;
      i = end + 1;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) fail(`unexpected character ${JSON.stringify(c)}`);
    i += (op as string).length;
    push("op", op as string, start);
  }
  out.push({ kind: "eof", value: "", line, col: i - lineStart + 1, space: true });
  return out;
}
