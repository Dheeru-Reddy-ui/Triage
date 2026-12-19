/**
 * Rego v1's syntax, for the subset TRiage evaluates (ADR-025): packages and imports; `default`,
 * complete rules, `contains` sets, partial objects, functions and `else`; bodies of expressions,
 * `some`, `every`, `not` and `with`; refs, calls, infix operators, composites and comprehensions.
 */
import type { Expr, Import, Literal, Loc, Module, Rule, RuleBranch, RuleKind, Term, With } from "./ast";
import { lex, RegoError, type Token } from "./lexer";

const KEYWORDS = new Set([
  "package",
  "import",
  "default",
  "if",
  "contains",
  "some",
  "in",
  "every",
  "not",
  "with",
  "as",
  "else",
  "true",
  "false",
  "null",
]);

/** Infix operators by precedence, lowest first; `in` binds loosest. */
const LEVELS: string[][] = [
  ["in"],
  ["==", "!=", "<", "<=", ">", ">="],
  ["|"],
  ["&"],
  ["+", "-"],
  ["*", "/", "%"],
];

export function parseModule(src: string, file: string): Module {
  return new Parser(lex(src, file), file).module();
}

const describe = (t: Token): string =>
  t.kind === "eof" ? "the end of the file" : t.kind === "nl" ? "a new line" : `\`${t.value}\``;

class Parser {
  private i = 0;
  constructor(
    private readonly toks: Token[],
    private readonly file: string,
  ) {}

  private peek(n = 0): Token {
    return this.toks[Math.min(this.i + n, this.toks.length - 1)] as Token;
  }
  private next(): Token {
    const t = this.peek();
    if (this.i < this.toks.length - 1) this.i++;
    return t;
  }
  private loc(t: Token = this.peek()): Loc {
    return { line: t.line, col: t.col };
  }
  private fail(msg: string, t: Token = this.peek()): never {
    throw new RegoError(msg, { file: this.file, line: t.line, col: t.col }, "parse");
  }
  private isOp(v: string, t: Token = this.peek()): boolean {
    return t.kind === "op" && t.value === v;
  }
  private isIdent(v: string, t: Token = this.peek()): boolean {
    return t.kind === "ident" && t.value === v;
  }
  private acceptOp(v: string): boolean {
    if (!this.isOp(v)) return false;
    this.next();
    return true;
  }
  private acceptIdent(v: string): boolean {
    if (!this.isIdent(v)) return false;
    this.next();
    return true;
  }
  private expectOp(v: string): Token {
    if (!this.isOp(v)) this.fail(`expected \`${v}\` but found ${describe(this.peek())}`);
    return this.next();
  }
  private expectIdent(v: string): Token {
    if (!this.isIdent(v)) this.fail(`expected \`${v}\` but found ${describe(this.peek())}`);
    return this.next();
  }
  private skipNl(): void {
    while (this.peek().kind === "nl") this.next();
  }
  /** The next token after any new lines, without taking them. */
  private peekPastNl(): Token {
    let j = this.i;
    while (this.toks[j]?.kind === "nl") j++;
    return (this.toks[j] ?? this.toks[this.toks.length - 1]) as Token;
  }
  /** A name that isn't a keyword. */
  private name(): string {
    const t = this.peek();
    if (t.kind !== "ident") this.fail(`expected a name but found ${describe(t)}`);
    if (KEYWORDS.has(t.value)) this.fail(`\`${t.value}\` is a keyword`);
    this.next();
    return t.value;
  }
  private endStatement(): void {
    const t = this.peek();
    if (t.kind === "nl" || t.kind === "eof") return;
    if (this.acceptOp(";")) return;
    this.fail(`expected a new line but found ${describe(t)}`);
  }

  module(): Module {
    this.skipNl();
    if (!this.isIdent("package")) this.fail("a policy file starts with `package`");
    this.next();
    const pkg = this.dotted();
    this.endStatement();
    const imports: Import[] = [];
    const rules: Rule[] = [];
    for (;;) {
      this.skipNl();
      if (this.peek().kind === "eof") break;
      if (this.isIdent("package")) this.fail("one package per file");
      if (this.isIdent("import")) imports.push(this.import());
      else rules.push(this.rule());
    }
    return { file: this.file, pkg, imports, rules };
  }

  private dotted(): string[] {
    const parts = [this.name()];
    while (this.isOp(".") && !this.peek().space) {
      this.next();
      const t = this.peek();
      if (t.kind !== "ident" || t.space) this.fail("expected a name after `.`");
      this.next();
      parts.push(t.value);
    }
    return parts;
  }

  private import(): Import {
    const at = this.loc(this.next());
    const path = this.dotted();
    if (!["data", "input", "rego", "future"].includes(path[0] as string))
      this.fail("an import names data, input, rego or future");
    let alias = path[path.length - 1] as string;
    if (this.acceptIdent("as")) alias = this.name();
    this.endStatement();
    return { path, alias, at };
  }

  private rule(): Rule {
    const start = this.peek();
    const at = this.loc(start);
    const isDefault = this.acceptIdent("default");
    const name = this.name();
    if (this.isOp(".") && !this.peek().space) this.fail("rules with a dotted name aren't supported");
    let kind: RuleKind = "complete";
    let args: Term[] | undefined;
    let key: Term | undefined;
    if (this.isOp("(") && !this.peek().space) {
      this.next();
      args = this.list(")");
      kind = "function";
    } else if (this.isIdent("contains")) {
      this.next();
      key = this.infix(0);
      kind = "set";
    } else if (this.isOp("[") && !this.peek().space) {
      this.next();
      this.skipNl();
      key = this.infix(0);
      this.skipNl();
      this.expectOp("]");
      kind = "object";
    }
    let value: Term | undefined;
    if (this.isOp(":=") || this.isOp("=")) {
      this.next();
      this.skipNl();
      value = this.infix(0);
    }
    if (kind === "object" && !value)
      this.fail(`\`${name}[...]\` needs a value; a set of values is \`${name} contains ...\``, start);
    if (kind === "set" && value) this.fail("a `contains` rule has no value", start);
    if (isDefault) {
      if (kind === "set" || kind === "object")
        this.fail("`default` is for complete rules and functions", start);
      if (!value) this.fail("a default rule needs a value", start);
      if (this.isIdent("if")) this.fail("a default rule has no body");
    }
    const branches: RuleBranch[] = [{ value: value ?? truth(at), body: this.ruleBody(), at }];
    for (;;) {
      const t = this.peekPastNl();
      if (!this.isIdent("else", t)) break;
      if (kind === "set" || kind === "object") this.fail("`else` is for complete rules and functions", t);
      this.skipNl();
      const et = this.next();
      let ev: Term | undefined;
      if (this.isOp(":=") || this.isOp("=")) {
        this.next();
        this.skipNl();
        ev = this.infix(0);
      }
      branches.push({ value: ev ?? truth(this.loc(et)), body: this.ruleBody(), at: this.loc(et) });
    }
    this.endStatement();
    return { name, kind, isDefault, args, key, branches, at };
  }

  private ruleBody(): Literal[] {
    if (this.isIdent("if")) {
      this.next();
      if (this.isOp("{")) {
        this.next();
        return this.body("}");
      }
      return [this.literal()];
    }
    if (this.isOp("{")) this.fail("Rego v1 writes `if` before a rule's body");
    return [];
  }

  /** Expressions separated by new lines or `;`, up to `close`. */
  private body(close: string): Literal[] {
    const lits: Literal[] = [];
    for (;;) {
      while (this.peek().kind === "nl" || this.isOp(";")) this.next();
      if (this.acceptOp(close)) return lits;
      if (this.peek().kind === "eof") this.fail(`missing \`${close}\``);
      lits.push(this.literal());
      const t = this.peek();
      if (!(t.kind === "nl" || this.isOp(";") || this.isOp(close)))
        this.fail(
          `expected a new line, \`;\` or \`${close}\` after the expression, but found ${describe(t)}`,
        );
    }
  }

  private varName(): string {
    const t = this.peek();
    if (t.kind === "ident" && t.value === "_") {
      this.next();
      return "_";
    }
    return this.name();
  }

  private literal(): Literal {
    const at = this.loc();
    let negated = false;
    let expr: Expr;
    if (this.acceptIdent("some")) {
      const vars = [this.varName()];
      while (this.acceptOp(",")) vars.push(this.varName());
      if (this.acceptIdent("in")) {
        if (vars.length > 2) this.fail("`some k, v in xs` takes at most two names");
        const coll = this.infix(1);
        expr =
          vars.length === 2
            ? { e: "some_in", key: vars[0], value: vars[1] as string, coll }
            : { e: "some_in", value: vars[0] as string, coll };
      } else expr = { e: "some", vars };
    } else if (this.acceptIdent("every")) {
      const first = this.varName();
      let key: string | undefined;
      let value = first;
      if (this.acceptOp(",")) {
        key = first;
        value = this.varName();
      }
      this.expectIdent("in");
      const coll = this.infix(1);
      this.expectOp("{");
      expr = { e: "every", key, value, coll, body: this.body("}") };
    } else {
      negated = this.acceptIdent("not");
      expr = this.expr();
    }
    const withs: With[] = [];
    for (;;) {
      if (!this.isIdent("with", this.peekPastNl())) break;
      this.skipNl();
      this.next();
      const target = this.postfix();
      this.expectIdent("as");
      withs.push({ target, value: this.infix(0) });
    }
    return { negated, expr, with: withs, at };
  }

  private expr(): Expr {
    const lhs = this.infix(0);
    if (this.acceptOp(":=")) {
      this.skipNl();
      return { e: "assign", lhs, rhs: this.infix(0) };
    }
    if (this.acceptOp("=")) {
      this.skipNl();
      return { e: "unify", lhs, rhs: this.infix(0) };
    }
    return { e: "term", term: lhs };
  }

  /** Infix expressions at `level` and tighter. In a composite's first element `|` starts a comprehension. */
  private infix(level: number, noPipe = false): Term {
    if (level >= LEVELS.length) return this.unary();
    let l = this.infix(level + 1, noPipe);
    for (;;) {
      const t = this.peek();
      if (level === 0) {
        if (!this.isIdent("in", t)) return l;
        this.next();
        this.skipNl();
        l = { t: "in", value: l, coll: this.infix(1, noPipe), at: l.at };
        continue;
      }
      if (t.kind !== "op" || !(LEVELS[level] as string[]).includes(t.value)) return l;
      if (noPipe && t.value === "|") return l;
      this.next();
      this.skipNl();
      l = { t: "op", op: t.value, l, r: this.infix(level + 1, noPipe), at: l.at };
    }
  }

  private unary(): Term {
    if (this.isOp("-")) {
      const t = this.next();
      const n = this.peek();
      if (n.kind === "number" && !n.space) {
        this.next();
        return { t: "scalar", v: -Number(n.value), at: this.loc(t) };
      }
      const at = this.loc(t);
      return { t: "op", op: "-", l: { t: "scalar", v: 0, at }, r: this.unary(), at };
    }
    return this.postfix();
  }

  private postfix(): Term {
    let term = this.primary();
    for (;;) {
      const t = this.peek();
      if (this.isOp(".", t) && !t.space) {
        this.next();
        const n = this.peek();
        if (n.kind !== "ident" || n.space) this.fail("expected a name after `.`");
        this.next();
        term = path(term, { t: "scalar", v: n.value, at: this.loc(n) });
        continue;
      }
      if (this.isOp("[", t) && !t.space) {
        this.next();
        this.skipNl();
        const idx = this.infix(0);
        this.skipNl();
        this.expectOp("]");
        term = path(term, idx);
        continue;
      }
      if (this.isOp("(", t) && !t.space) {
        const fn = callName(term);
        if (!fn) this.fail("only a name can be called");
        this.next();
        term = { t: "call", fn, args: this.list(")"), at: term.at };
        continue;
      }
      return term;
    }
  }

  private primary(): Term {
    const t = this.peek();
    const at = this.loc(t);
    switch (t.kind) {
      case "number":
        this.next();
        return { t: "scalar", v: Number(t.value), at };
      case "string":
        this.next();
        return { t: "scalar", v: t.value, at };
      case "ident":
        if (t.value === "true" || t.value === "false") {
          this.next();
          return { t: "scalar", v: t.value === "true", at };
        }
        if (t.value === "null") {
          this.next();
          return { t: "scalar", v: null, at };
        }
        if (t.value === "set" && this.isOp("(", this.peek(1)) && this.isOp(")", this.peek(2))) {
          this.next();
          this.next();
          this.next();
          return { t: "set", items: [], at };
        }
        // `contains` is a keyword in rule heads and a built-in everywhere else.
        if (
          KEYWORDS.has(t.value) &&
          !(t.value === "contains" && this.isOp("(", this.peek(1)) && !this.peek(1).space)
        )
          this.fail(`unexpected \`${t.value}\``);
        this.next();
        return { t: "var", name: t.value, at };
      case "op":
        if (t.value === "(") {
          this.next();
          this.skipNl();
          const x = this.infix(0);
          this.skipNl();
          this.expectOp(")");
          return x;
        }
        if (t.value === "[") return this.bracket();
        if (t.value === "{") return this.brace();
    }
    return this.fail(`unexpected ${describe(t)}`);
  }

  /** `[...]`: an array or an array comprehension. */
  private bracket(): Term {
    const at = this.loc(this.next());
    this.skipNl();
    if (this.acceptOp("]")) return { t: "array", items: [], at };
    const first = this.infix(0, true);
    this.skipNl();
    if (this.acceptOp("|")) return { t: "arraycomp", head: first, body: this.body("]"), at };
    return { t: "array", items: this.rest(first, "]"), at };
  }

  /** `{...}`: an object, a set, or their comprehensions. `{}` is the empty object. */
  private brace(): Term {
    const at = this.loc(this.next());
    this.skipNl();
    if (this.acceptOp("}")) return { t: "object", entries: [], at };
    const first = this.infix(0, true);
    this.skipNl();
    if (this.acceptOp(":")) {
      this.skipNl();
      const value = this.infix(0, true);
      this.skipNl();
      if (this.acceptOp("|")) return { t: "objcomp", key: first, value, body: this.body("}"), at };
      const entries: Array<[Term, Term]> = [[first, value]];
      while (this.acceptOp(",")) {
        this.skipNl();
        if (this.isOp("}")) break;
        const k = this.infix(0);
        this.skipNl();
        this.expectOp(":");
        this.skipNl();
        entries.push([k, this.infix(0)]);
        this.skipNl();
      }
      this.expectOp("}");
      return { t: "object", entries, at };
    }
    if (this.acceptOp("|")) return { t: "setcomp", head: first, body: this.body("}"), at };
    return { t: "set", items: this.rest(first, "}"), at };
  }

  private rest(first: Term, close: string): Term[] {
    const items = [first];
    while (this.acceptOp(",")) {
      this.skipNl();
      if (this.isOp(close)) break;
      items.push(this.infix(0));
      this.skipNl();
    }
    this.expectOp(close);
    return items;
  }

  /** Terms separated by commas, up to `close`. */
  private list(close: string): Term[] {
    const items: Term[] = [];
    this.skipNl();
    if (this.acceptOp(close)) return items;
    for (;;) {
      items.push(this.infix(0));
      this.skipNl();
      if (this.acceptOp(close)) return items;
      this.expectOp(",");
      this.skipNl();
      if (this.acceptOp(close)) return items;
    }
  }
}

const truth = (at: Loc): Term => ({ t: "scalar", v: true, at });

function path(term: Term, el: Term): Term {
  return term.t === "ref"
    ? { ...term, path: [...term.path, el] }
    : { t: "ref", head: term, path: [el], at: term.at };
}

/** `count`, `regex.match`, `people.same`: a name and its dotted parts. */
function callName(term: Term): string[] | undefined {
  if (term.t === "var") return [term.name];
  if (term.t !== "ref" || term.head.t !== "var") return undefined;
  const parts = [term.head.name];
  for (const p of term.path) {
    if (p.t !== "scalar" || typeof p.v !== "string") return undefined;
    parts.push(p.v);
  }
  return parts;
}
