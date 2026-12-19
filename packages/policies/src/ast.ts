/** Rego's syntax tree, for the v1 subset TRiage evaluates (ADR-025). */

export interface Loc {
  line: number;
  col: number;
}

export type Term =
  | { t: "scalar"; v: null | boolean | number | string; at: Loc }
  | { t: "var"; name: string; at: Loc }
  /** `head.a[b]...`: each path element is a term; `.a` is the string "a". */
  | { t: "ref"; head: Term; path: Term[]; at: Loc }
  | { t: "array"; items: Term[]; at: Loc }
  | { t: "object"; entries: Array<[Term, Term]>; at: Loc }
  | { t: "set"; items: Term[]; at: Loc }
  /** A call: a built-in (`count`, `regex.match`) or a function rule (`people.same`). */
  | { t: "call"; fn: string[]; args: Term[]; at: Loc }
  /** An infix operator: arithmetic, comparison, `&`, `|`. */
  | { t: "op"; op: string; l: Term; r: Term; at: Loc }
  /** `x in xs`, `k, v in xs`. */
  | { t: "in"; key?: Term | undefined; value: Term; coll: Term; at: Loc }
  | { t: "arraycomp"; head: Term; body: Literal[]; at: Loc }
  | { t: "setcomp"; head: Term; body: Literal[]; at: Loc }
  | { t: "objcomp"; key: Term; value: Term; body: Literal[]; at: Loc };

export type Expr =
  | { e: "term"; term: Term }
  | { e: "assign"; lhs: Term; rhs: Term }
  | { e: "unify"; lhs: Term; rhs: Term }
  | { e: "some"; vars: string[] }
  | { e: "some_in"; key?: string | undefined; value: string; coll: Term }
  | { e: "every"; key?: string | undefined; value: string; coll: Term; body: Literal[] };

export interface With {
  target: Term;
  value: Term;
}

export interface Literal {
  negated: boolean;
  expr: Expr;
  with: With[];
  at: Loc;
}

export type RuleKind = "complete" | "set" | "object" | "function";

export interface RuleBranch {
  /** The value; `true` when the head names none. */
  value: Term;
  body: Literal[];
  at: Loc;
}

export interface Rule {
  name: string;
  kind: RuleKind;
  isDefault: boolean;
  /** Function parameters. */
  args?: Term[] | undefined;
  /** A partial set's element or a partial object's key. */
  key?: Term | undefined;
  /** The rule and its `else` branches, in order. */
  branches: RuleBranch[];
  at: Loc;
}

export interface Import {
  path: string[];
  alias: string;
  at: Loc;
}

export interface Module {
  file: string;
  pkg: string[];
  imports: Import[];
  rules: Rule[];
}
