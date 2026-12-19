/**
 * A compiled Rego program: every module's rules turned into closures that evaluate top-down with
 * backtracking (each term calls its continuation once per value it can take), base documents from
 * data.json files, and the data tree they share. Literals run in the order they're written: unlike
 * OPA, nothing is reordered, so a variable is assigned before it's used (ADR-025).
 */
import type { Expr, Literal, Loc, Module, Rule, RuleKind, Term, With } from "./ast";
import { BUILTINS, member, memberKV, OPERATORS } from "./builtins";
import { RegoError } from "./lexer";
import { parseModule } from "./parser";
import { equal, format, fromJS, RObject, RSet, toJS, type Value } from "./value";

type K = (v: Value) => boolean;
/** Evaluates a term: calls `k` once per value, stops when `k` returns true, returns whether it stopped. */
type Gen = (e: Env, k: K) => boolean;
type BK = () => boolean;
/** Evaluates a term that has at most one value: the value, or undefined. */
type Det = (e: Env) => Value | undefined;
/** A compiled term: a generator always, and a direct evaluation when it has at most one value. */
interface C {
  g: Gen;
  d?: Det | undefined;
}
/** Evaluates a body or a literal: calls `k` once per solution. */
type BGen = (e: Env, k: BK) => boolean;
/** Matches a value against a pattern, binding its variables. */
type Match = (e: Env, v: Value, k: BK) => boolean;

interface Env {
  s: Array<Value | undefined>;
  c: Ctx;
}

interface Override {
  path: string[];
  value: Value;
}

interface Ctx {
  input: Value | undefined;
  overrides: Override[] | undefined;
  cache: Map<object, Value | typeof PENDING | typeof UNDEF>;
  /** Function results by their arguments (Rego functions are pure): a trie, one level per argument. */
  calls: Map<Group, Memo>;
  nowNs: number;
  prints: string[];
  budget: { left: number };
  depth: number;
}

type Memo = Map<unknown, unknown>;

const PENDING = Symbol("pending");
const NOARGS = Symbol("no arguments");
const UNDEF = Symbol("undefined");
const STOP: BK = () => true;

interface PkgNode {
  kind: "pkg";
  path: string[];
  children: Map<string, PkgNode | Group>;
  base: RObject | undefined;
}

interface Branch {
  body: BGen;
  value: Gen;
  /** The value doesn't depend on the body: the first solution decides. */
  constant: boolean;
}

interface Def {
  frame: { size: number };
  params: Match[] | undefined;
  key: Gen | undefined;
  branches: Branch[];
  file: string;
  at: Loc;
}

interface Group {
  kind: "group";
  path: string[];
  ruleKind: RuleKind;
  arity: number;
  sources: Array<{ rule: Rule; mod: Module }>;
  defs: Def[];
  fallback: { value: Gen; frame: number } | undefined;
}

export interface RuleInfo {
  path: string;
  kind: RuleKind;
  file: string;
  line: number;
}

export interface TestResult {
  package: string;
  name: string;
  file: string;
  line: number;
  pass: boolean;
  skipped: boolean;
  error?: string | undefined;
  ms: number;
  prints: string[];
}

export interface EvalOptions {
  /** time.now_ns(), in nanoseconds. Policies should read input.now instead. */
  nowNs?: number | undefined;
  /** Steps (iterations) the evaluation may take before it stops with an error. */
  budget?: number | undefined;
}

export interface EvalResult {
  /** The value as JSON; undefined when the document is undefined. */
  value: unknown;
  prints: string[];
}

/** Every problem in a set of policy files, each with its file, line and column. */
export class RegoErrors extends Error {
  constructor(readonly errors: RegoError[]) {
    super(errors.map((e) => e.message).join("\n"));
    this.name = "RegoErrors";
  }
}

const unsafe = (name: string) =>
  new RegoError(`var ${name} is unsafe: nothing assigns it before this point`, undefined, "eval");

/** A value's elements and keys, in Rego's order. */
function iterate(c: Ctx, v: Value, f: (key: Value, val: Value) => boolean): boolean {
  if (Array.isArray(v)) {
    for (let j = 0; j < v.length; j++) {
      if (--c.budget.left < 0) throw budgetError();
      if (f(j, v[j] as Value)) return true;
    }
    return false;
  }
  if (v instanceof RObject) {
    for (const [key, val] of v.sorted()) {
      if (--c.budget.left < 0) throw budgetError();
      if (f(key, val)) return true;
    }
    return false;
  }
  if (v instanceof RSet) {
    for (const x of v.sorted()) {
      if (--c.budget.left < 0) throw budgetError();
      if (f(x, x)) return true;
    }
  }
  return false;
}
const budgetError = () => new RegoError("the evaluation took too many steps", undefined, "eval");

function index(v: Value, key: Value): Value | undefined {
  if (Array.isArray(v))
    return typeof key === "number" && Number.isInteger(key) && key >= 0 ? v[key] : undefined;
  if (v instanceof RObject) return v.get(key);
  if (v instanceof RSet) return v.has(key) ? key : undefined;
  return undefined;
}

function walkStatic(v: Value | undefined, path: readonly Value[]): Value | undefined {
  let cur = v;
  for (const p of path) {
    if (cur === undefined) return undefined;
    cur = index(cur, p);
  }
  return cur;
}

function deepSet(v: Value | undefined, path: readonly string[], x: Value): Value {
  if (path.length === 0) return x;
  const o = v instanceof RObject ? v.copy() : new RObject();
  const [head, ...rest] = path as [string, ...string[]];
  o.set(head, deepSet(o.get(head), rest, x));
  return o;
}

const isPrefix = (p: readonly string[], of: readonly string[]) =>
  p.length <= of.length && p.every((s, i) => s === of[i]);

/** The constant value of a term with no variables, calls or comprehensions. */
function constOf(t: Term): Value | undefined {
  switch (t.t) {
    case "scalar":
      return t.v;
    case "array": {
      const out: Value[] = [];
      for (const x of t.items) {
        const v = constOf(x);
        if (v === undefined) return undefined;
        out.push(v);
      }
      return out;
    }
    case "set": {
      const out = new RSet();
      for (const x of t.items) {
        const v = constOf(x);
        if (v === undefined) return undefined;
        out.add(v);
      }
      return out;
    }
    case "object": {
      const out = new RObject();
      for (const [kt, vt] of t.entries) {
        const k = constOf(kt);
        const v = constOf(vt);
        if (k === undefined || v === undefined) return undefined;
        out.set(k, v);
      }
      return out;
    }
    default:
      return undefined;
  }
}

class Scope {
  readonly vars = new Map<string, number>();
  constructor(
    readonly frame: { size: number },
    readonly parent?: Scope | undefined,
  ) {}
  lookup(name: string): number | undefined {
    return this.vars.get(name) ?? this.parent?.lookup(name);
  }
  declare(name: string): number {
    const slot = this.frame.size++;
    this.vars.set(name, slot);
    return slot;
  }
  fresh(): number {
    return this.frame.size++;
  }
}

type Resolved =
  { kind: "local"; slot: number } | { kind: "input"; path: string[] } | { kind: "data"; path: string[] };

export class Program {
  readonly root: PkgNode = { kind: "pkg", path: [], children: new Map(), base: undefined };
  readonly modules: Module[] = [];
  private readonly groups: Group[] = [];

  /**
   * Parses and compiles `files`: `.rego` modules, and `data.json` documents placed at their folder's
   * path (`triage/config/data.json` is `data.triage.config`). Throws RegoErrors with every problem.
   */
  constructor(files: Record<string, string>) {
    const errors: RegoError[] = [];
    const paths = Object.keys(files).sort();
    for (const path of paths) {
      const src = files[path] as string;
      if (path.endsWith(".rego")) {
        try {
          this.modules.push(parseModule(src, path));
        } catch (e) {
          errors.push(asRegoError(e, path));
        }
      }
    }
    for (const mod of this.modules) {
      for (const rule of mod.rules) {
        try {
          this.register(rule, mod);
        } catch (e) {
          errors.push(asRegoError(e, mod.file, rule.at));
        }
      }
    }
    for (const path of paths) {
      if (!(path === "data.json" || path.endsWith("/data.json"))) continue;
      try {
        this.addData(path, files[path] as string);
      } catch (e) {
        errors.push(asRegoError(e, path));
      }
    }
    const compilers = new Map<Module, RuleCompiler | undefined>();
    for (const mod of this.modules) {
      try {
        compilers.set(mod, new RuleCompiler(this, mod));
      } catch (e) {
        errors.push(asRegoError(e, mod.file));
      }
    }
    for (const g of this.groups) {
      for (const { rule, mod } of g.sources) {
        const c = compilers.get(mod);
        if (!c) continue;
        try {
          if (rule.isDefault) g.fallback = c.fallback(rule);
          else g.defs.push(c.rule(rule));
        } catch (e) {
          errors.push(asRegoError(e, mod.file, rule.at));
        }
      }
    }
    if (errors.length > 0) throw new RegoErrors(errors);
  }

  private node(path: readonly string[], file: string, at?: Loc): PkgNode {
    let node = this.root;
    for (const seg of path) {
      const child = node.children.get(seg);
      if (child?.kind === "group")
        throw new RegoError(`package ${path.join(".")} conflicts with rule ${child.path.join(".")}`, {
          file,
          line: at?.line ?? 1,
          col: at?.col ?? 1,
        });
      if (child) node = child;
      else {
        const next: PkgNode = {
          kind: "pkg",
          path: [...node.path, seg],
          children: new Map(),
          base: undefined,
        };
        node.children.set(seg, next);
        node = next;
      }
    }
    return node;
  }

  private register(rule: Rule, mod: Module): void {
    const at = { file: mod.file, line: rule.at.line, col: rule.at.col };
    const pkg = this.node(mod.pkg, mod.file, rule.at);
    const existing = pkg.children.get(rule.name);
    const arity = rule.args?.length ?? 0;
    if (existing?.kind === "pkg")
      throw new RegoError(
        `rule ${rule.name} conflicts with package ${existing.path.join(".")}`,
        at,
        "compile",
      );
    if (existing) {
      if (existing.ruleKind !== rule.kind)
        throw new RegoError(
          `rule ${rule.name} is defined as a ${rule.kind} rule and as a ${existing.ruleKind} rule`,
          at,
          "compile",
        );
      if (existing.arity !== arity)
        throw new RegoError(
          `function ${rule.name} is defined with ${arity} and with ${existing.arity} arguments`,
          at,
          "compile",
        );
      if (rule.isDefault && existing.sources.some((s) => s.rule.isDefault))
        throw new RegoError(`rule ${rule.name} has more than one default`, at, "compile");
      existing.sources.push({ rule, mod });
      return;
    }
    const g: Group = {
      kind: "group",
      path: [...mod.pkg, rule.name],
      ruleKind: rule.kind,
      arity,
      sources: [{ rule, mod }],
      defs: [],
      fallback: undefined,
    };
    pkg.children.set(rule.name, g);
    this.groups.push(g);
  }

  private addData(path: string, src: string): void {
    let doc: unknown;
    try {
      doc = JSON.parse(src);
    } catch (e) {
      throw new RegoError(`isn't JSON: ${(e as Error).message}`, { file: path, line: 1, col: 1 }, "parse");
    }
    const value = fromJS(doc);
    if (!(value instanceof RObject))
      throw new RegoError("a data.json file holds an object", { file: path, line: 1, col: 1 }, "compile");
    const dir = path.split("/").slice(0, -1);
    const node = this.node(dir, path);
    for (const [k] of value.entries())
      if (typeof k === "string" && node.children.get(k)?.kind === "group")
        throw new RegoError(
          `data.${[...dir, k].join(".")} is both a rule and data`,
          { file: path, line: 1, col: 1 },
          "compile",
        );
    node.base = node.base ? mergeData(node.base, value) : value;
  }

  /** The rules, for an outline of the program. */
  rules(): RuleInfo[] {
    return this.groups.map((g) => {
      const src = g.sources[0] as { rule: Rule; mod: Module };
      return { path: g.path.join("."), kind: g.ruleKind, file: src.mod.file, line: src.rule.at.line };
    });
  }

  /** `data.<path>` for `input`. */
  evaluate(path: string, input?: unknown, opts: EvalOptions = {}): EvalResult {
    const c = this.context(input === undefined ? undefined : fromJS(input), opts);
    const v = this.readData(c, parseDataPath(path));
    return { value: v === undefined ? undefined : toJS(v), prints: c.prints };
  }

  /** Runs every `test_` rule: a test passes when it's true. */
  test(
    opts: { filter?: ((pkg: string, name: string) => boolean) | undefined } & EvalOptions = {},
  ): TestResult[] {
    const out: TestResult[] = [];
    for (const g of this.groups) {
      const name = g.path[g.path.length - 1] as string;
      const pkg = g.path.slice(0, -1).join(".");
      const skipped = name.startsWith("todo_test_");
      if (!(name.startsWith("test_") || skipped) || g.ruleKind !== "complete") continue;
      if (opts.filter && !opts.filter(pkg, name)) continue;
      const src = g.sources[0] as { rule: Rule; mod: Module };
      const base = { package: pkg, name, file: src.mod.file, line: src.rule.at.line };
      if (skipped) {
        out.push({ ...base, pass: false, skipped: true, ms: 0, prints: [] });
        continue;
      }
      const c = this.context(undefined, opts);
      const t0 = performance.now();
      try {
        const v = this.evalGroup(c, g);
        out.push({ ...base, pass: v === true, skipped: false, ms: performance.now() - t0, prints: c.prints });
      } catch (e) {
        out.push({
          ...base,
          pass: false,
          skipped: false,
          error: e instanceof Error ? e.message : String(e),
          ms: performance.now() - t0,
          prints: c.prints,
        });
      }
    }
    return out;
  }

  private context(input: Value | undefined, opts: EvalOptions): Ctx {
    return {
      input,
      overrides: undefined,
      cache: new Map(),
      calls: new Map(),
      nowNs: opts.nowNs ?? Date.now() * 1e6,
      prints: [],
      budget: { left: opts.budget ?? 5_000_000 },
      depth: 0,
    };
  }

  /** Where a data path leads: a rule (and what's left of the path), or a package. */
  locate(path: readonly string[]): { group: Group; rest: string[] } | { pkg: PkgNode; rest: string[] } {
    let node = this.root;
    for (let i = 0; i < path.length; i++) {
      const child = node.children.get(path[i] as string);
      if (!child) return { pkg: node, rest: path.slice(i) };
      if (child.kind === "group") return { group: child, rest: path.slice(i + 1) };
      node = child;
    }
    return { pkg: node, rest: [] };
  }

  readData(c: Ctx, path: readonly string[]): Value | undefined {
    if (c.overrides) {
      for (const o of c.overrides)
        if (isPrefix(o.path, path)) return walkStatic(o.value, path.slice(o.path.length));
      let v = this.readPlain(c, path);
      for (const o of [...c.overrides].reverse())
        if (o.path.length > path.length && isPrefix(path, o.path))
          v = deepSet(v, o.path.slice(path.length), o.value);
      return v;
    }
    return this.readPlain(c, path);
  }

  private readPlain(c: Ctx, path: readonly string[]): Value | undefined {
    return this.readAt(c, this.locate(path));
  }

  /** Reads a located path (no `with` overrides in effect). */
  readAt(c: Ctx, at: ReturnType<Program["locate"]>): Value | undefined {
    if ("group" in at) {
      if (at.group.ruleKind === "function") return undefined;
      return walkStatic(this.evalGroup(c, at.group), at.rest);
    }
    if (at.rest.length === 0) return this.materialize(c, at.pkg);
    return walkStatic(at.pkg.base, at.rest);
  }

  /** A package as a document: its data and its rules' values. */
  private materialize(c: Ctx, node: PkgNode): RObject {
    const hit = c.cache.get(node);
    if (hit instanceof RObject) return hit;
    const out = node.base ? node.base.copy() : new RObject();
    for (const [name, child] of node.children) {
      if (child.kind === "pkg") out.set(name, this.materialize(c, child));
      else if (child.ruleKind !== "function") {
        const v = this.evalGroup(c, child);
        if (v !== undefined) out.set(name, v);
      }
    }
    c.cache.set(node, out);
    return out;
  }

  evalGroup(c: Ctx, g: Group): Value | undefined {
    const hit = c.cache.get(g);
    if (hit !== undefined) {
      if (hit === PENDING)
        throw new RegoError(`rule ${g.path.join(".")} depends on itself`, undefined, "eval");
      return hit === UNDEF ? undefined : hit;
    }
    c.cache.set(g, PENDING);
    let out: Value | undefined;
    try {
      out = this.evalGroupNow(c, g);
    } catch (e) {
      c.cache.delete(g);
      throw e;
    }
    c.cache.set(g, out === undefined ? UNDEF : out);
    return out;
  }

  private evalGroupNow(c: Ctx, g: Group): Value | undefined {
    switch (g.ruleKind) {
      case "complete":
        return this.complete(c, g, undefined);
      case "set": {
        const out = new RSet();
        for (const d of g.defs) {
          const e: Env = { s: new Array(d.frame.size), c };
          const key = d.key as Gen;
          located(d, () =>
            (d.branches[0] as Branch).body(e, () =>
              key(e, (v) => {
                out.add(v);
                return false;
              }),
            ),
          );
        }
        return out;
      }
      case "object": {
        const out = new RObject();
        for (const d of g.defs) {
          const e: Env = { s: new Array(d.frame.size), c };
          const key = d.key as Gen;
          const b = d.branches[0] as Branch;
          located(d, () =>
            b.body(e, () =>
              key(e, (k) =>
                b.value(e, (v) => {
                  const prev = out.get(k);
                  if (prev !== undefined && !equal(prev, v))
                    throw new RegoError(
                      `object ${g.path.join(".")}: two values for key ${format(k)}`,
                      undefined,
                      "eval",
                    );
                  out.set(k, v);
                  return false;
                }),
              ),
            ),
          );
        }
        return out;
      }
      default:
        throw new RegoError(`${g.path.join(".")} is a function: call it`, undefined, "eval");
    }
  }

  /** A complete rule or a function call: one value across all its definitions, or undefined. */
  complete(c: Ctx, g: Group, args: Value[] | undefined): Value | undefined {
    let result: Value | undefined;
    for (const d of g.defs) {
      let v: Value | undefined;
      try {
        v = this.def(c, d, args);
      } catch (e) {
        throw asRegoError(e, d.file, d.at);
      }
      if (v === undefined) continue;
      if (result !== undefined && !equal(result, v))
        throw new RegoError(
          `${g.path.join(".")}: ${args ? "functions" : "complete rules"} must not produce multiple outputs`,
          { file: d.file, line: d.at.line, col: d.at.col },
          "eval",
        );
      result = v;
    }
    if (result === undefined && g.fallback) {
      const e: Env = { s: new Array(g.fallback.frame), c };
      g.fallback.value(e, (v) => {
        result = v;
        return true;
      });
    }
    return result;
  }

  private def(c: Ctx, d: Def, args: Value[] | undefined): Value | undefined {
    for (const b of d.branches) {
      const e: Env = { s: new Array(d.frame.size), c };
      let out: Value | undefined;
      const run = (): boolean =>
        b.body(e, () =>
          b.value(e, (v) => {
            if (out !== undefined && !equal(out, v))
              throw new RegoError("complete rules must not produce multiple outputs", undefined, "eval");
            out = v;
            return b.constant;
          }),
        );
      if (args) {
        const params = d.params as Match[];
        const step = (i: number): boolean =>
          i === params.length ? run() : (params[i] as Match)(e, args[i] as Value, () => step(i + 1));
        step(0);
      } else run();
      if (out !== undefined) return out;
    }
    return undefined;
  }

  call(c: Ctx, g: Group, args: Value[]): Value | undefined {
    // A trie over the arguments: scalars by value, arrays, objects and sets by identity (a
    // structurally equal copy misses, which costs time, never correctness).
    let node = c.calls.get(g);
    if (!node) {
      node = new Map();
      c.calls.set(g, node);
    }
    for (let i = 0; i < args.length - 1; i++) {
      const a = args[i];
      let next = node.get(a) as Memo | undefined;
      if (!next) {
        next = new Map();
        node.set(a, next);
      }
      node = next;
    }
    const last = args.length ? args[args.length - 1] : NOARGS;
    const hit = node.get(last);
    if (hit !== undefined) return hit === UNDEF ? undefined : (hit as Value);
    if (++c.depth > 200)
      throw new RegoError(`function ${g.path.join(".")} calls itself too deeply`, undefined, "eval");
    try {
      const out = this.complete(c, g, args);
      node.set(last, out === undefined ? UNDEF : out);
      return out;
    } finally {
      c.depth--;
    }
  }
}

function located<T>(d: Def, f: () => T): T {
  try {
    return f();
  } catch (e) {
    throw asRegoError(e, d.file, d.at);
  }
}

function asRegoError(e: unknown, file: string, at?: Loc): RegoError {
  if (e instanceof RegoError)
    return e.at ? e : new RegoError(e.message, { file, line: at?.line ?? 1, col: at?.col ?? 1 }, e.kind);
  if (e instanceof RangeError)
    return new RegoError("the evaluation ran out of stack", { file, line: at?.line ?? 1, col: at?.col ?? 1 });
  throw e;
}

function mergeData(a: RObject, b: RObject): RObject {
  const out = a.copy();
  for (const [k, v] of b.entries()) {
    const prev = out.get(k);
    out.set(k, prev instanceof RObject && v instanceof RObject ? mergeData(prev, v) : v);
  }
  return out;
}

/** `data.a.b.c`, `a.b.c` or `a/b/c` to ["a", "b", "c"]. */
export function parseDataPath(path: string): string[] {
  const parts = path.split(/[./]/).filter((p) => p !== "");
  return parts[0] === "data" ? parts.slice(1) : parts;
}

/** Compiles one module's rules, resolving names against its package and imports. */
class RuleCompiler {
  private readonly aliases = new Map<string, string[]>();
  private readonly pkgPath: string[];

  constructor(
    private readonly prog: Program,
    private readonly mod: Module,
  ) {
    this.pkgPath = mod.pkg;
    for (const imp of mod.imports) {
      if (imp.path[0] === "rego" || imp.path[0] === "future") continue;
      if (this.aliases.has(imp.alias)) this.fail(`import ${imp.alias} appears twice`, imp.at);
      this.aliases.set(imp.alias, imp.path);
    }
  }

  private fail(msg: string, at: Loc): never {
    throw new RegoError(msg, { file: this.mod.file, line: at.line, col: at.col }, "compile");
  }

  rule(rule: Rule): Def {
    const frame = { size: 0 };
    const root = new Scope(frame);
    const params = rule.args?.map((a) => this.param(a, root));
    let key: Gen | undefined;
    const branches = rule.branches.map((b, i) => {
      const sc = new Scope(frame, root);
      const body = this.body(b.body, sc);
      if (i === 0 && rule.key) key = this.term(rule.key, sc);
      const value = this.term(b.value, sc);
      return { body, value, constant: constOf(b.value) !== undefined };
    });
    return { frame, params, key, branches, file: this.mod.file, at: rule.at };
  }

  fallback(rule: Rule): { value: Gen; frame: number } {
    const b = rule.branches[0] as { value: Term };
    const frame = { size: 0 };
    const sc = new Scope(frame);
    if (rule.args) for (const a of rule.args) this.param(a, sc);
    return { value: this.term(b.value, sc), frame: frame.size };
  }

  /** A function parameter: a variable of its own, or a pattern the argument must match. */
  private param(t: Term, sc: Scope): Match {
    if (t.t === "var") {
      if (t.name === "_") return (_e, _v, k) => k();
      const slot = sc.vars.get(t.name) ?? sc.declare(t.name);
      return bindOrCompare(slot);
    }
    return this.pattern(t, sc, false);
  }

  private resolve(name: string, sc: Scope): Resolved | undefined {
    const slot = sc.lookup(name);
    if (slot !== undefined) return { kind: "local", slot };
    if (name === "input") return { kind: "input", path: [] };
    if (name === "data") return { kind: "data", path: [] };
    const alias = this.aliases.get(name);
    if (alias)
      return alias[0] === "input"
        ? { kind: "input", path: alias.slice(1) }
        : { kind: "data", path: alias.slice(1) };
    const local = this.prog.locate([...this.pkgPath, name]);
    if ("group" in local && local.rest.length === 0) return { kind: "data", path: [...this.pkgPath, name] };
    return undefined;
  }

  body(lits: Literal[], sc: Scope): BGen {
    const gens = lits.map((l) => this.literal(l, sc));
    let g: BGen = (_e, k) => k();
    for (let i = gens.length - 1; i >= 0; i--) {
      const cur = gens[i] as BGen;
      const next = g;
      g = i === gens.length - 1 ? cur : (e, k) => cur(e, () => next(e, k));
    }
    return g;
  }

  private literal(lit: Literal, sc: Scope): BGen {
    let g: BGen;
    if (lit.negated) {
      const inner = this.expr(lit.expr, new Scope(sc.frame, sc), lit.at);
      g = (e, k) => (inner(e, STOP) ? false : k());
    } else g = this.expr(lit.expr, sc, lit.at);
    if (lit.with.length > 0) {
      const w = this.withs(lit.with, sc);
      const inner = g;
      g = (e, k) => w(e, (c) => inner({ s: e.s, c }, k));
    }
    const file = this.mod.file;
    const at = lit.at;
    const run = g;
    return (e, k) => {
      try {
        return run(e, k);
      } catch (err) {
        if (err instanceof RegoError && !err.at)
          throw new RegoError(err.message, { file, line: at.line, col: at.col }, err.kind);
        throw err;
      }
    };
  }

  private withs(ws: With[], sc: Scope): (e: Env, k: (c: Ctx) => boolean) => boolean {
    const targets = ws.map((w) => {
      const path = this.staticPath(w.target, sc);
      if (!path) this.fail("`with` replaces input or data at a fixed path", w.target.at);
      return { path, value: this.term(w.value, sc) };
    });
    return (e, k) => {
      const vals: Value[] = [];
      const step = (i: number): boolean => {
        if (i === targets.length) {
          let input = e.c.input;
          const overrides: Override[] = [...(e.c.overrides ?? [])];
          targets.forEach((t, j) => {
            const v = vals[j] as Value;
            if (t.path.root === "input") input = deepSet(input, t.path.path, v);
            else overrides.unshift({ path: t.path.path, value: v });
          });
          const c: Ctx = {
            ...e.c,
            input,
            overrides: overrides.length ? overrides : undefined,
            cache: new Map(),
            calls: new Map(),
          };
          return k(c);
        }
        return (targets[i] as { value: Gen }).value(e, (v) => {
          vals[i] = v;
          return step(i + 1);
        });
      };
      return step(0);
    };
  }

  /** `input.a.b` or `data.x.y` (through imports too), as a root and a path of names. */
  private staticPath(t: Term, sc: Scope): { root: "input" | "data"; path: string[] } | undefined {
    const head = t.t === "ref" ? t.head : t;
    const rest = t.t === "ref" ? t.path : [];
    if (head.t !== "var") return undefined;
    const r = this.resolve(head.name, sc);
    if (!r || r.kind === "local") return undefined;
    const path = [...r.path];
    for (const p of rest) {
      if (p.t !== "scalar" || typeof p.v !== "string") return undefined;
      path.push(p.v);
    }
    return { root: r.kind, path };
  }

  private expr(x: Expr, sc: Scope, at: Loc): BGen {
    switch (x.e) {
      case "term": {
        const c = this.compile(x.term, sc);
        const d = c.d;
        if (d)
          return (e, k) => {
            const v = d(e);
            return v === undefined || v === false ? false : k();
          };
        const g = c.g;
        return (e, k) => g(e, (v) => (v === false ? false : k()));
      }
      case "assign":
        return this.assign(x.lhs, x.rhs, sc);
      case "unify":
        return this.unify(x.lhs, x.rhs, sc);
      case "some":
        for (const v of x.vars) if (v !== "_") this.declareNew(v, sc, at);
        return (_e, k) => k();
      case "some_in": {
        const coll = this.compile(x.coll, sc);
        const ks = x.key === undefined ? undefined : this.declareNew(x.key, sc, at);
        const vs = this.declareNew(x.value, sc, at);
        const each = (e: Env, c: Value, k: BK): boolean =>
          iterate(e.c, c, (key, val) => {
            if (ks !== undefined) e.s[ks] = key;
            e.s[vs] = val;
            const r = k();
            if (ks !== undefined) e.s[ks] = undefined;
            e.s[vs] = undefined;
            return r;
          });
        const d = coll.d;
        if (d)
          return (e, k) => {
            const c = d(e);
            return c === undefined ? false : each(e, c, k);
          };
        const g = coll.g;
        return (e, k) => g(e, (c) => each(e, c, k));
      }
      case "every": {
        const coll = this.term(x.coll, sc);
        const inner = new Scope(sc.frame, sc);
        const ks = x.key === undefined ? undefined : this.declareNew(x.key, inner, at);
        const vs = this.declareNew(x.value, inner, at);
        const body = this.body(x.body, inner);
        return (e, k) =>
          coll(e, (c) => {
            const failed = iterate(e.c, c, (key, val) => {
              if (ks !== undefined) e.s[ks] = key;
              e.s[vs] = val;
              const found = body(e, STOP);
              if (ks !== undefined) e.s[ks] = undefined;
              e.s[vs] = undefined;
              return !found;
            });
            return failed ? false : k();
          });
      }
    }
  }

  private declareNew(name: string, sc: Scope, at: Loc): number {
    if (name === "_") return sc.fresh();
    if (sc.vars.has(name)) this.fail(`var ${name} is declared above`, at);
    return sc.declare(name);
  }

  private assign(lhs: Term, rhs: Term, sc: Scope): BGen {
    const c = this.compile(rhs, sc);
    const g = c.g;
    if (lhs.t === "var") {
      if (lhs.name === "_") return (e, k) => g(e, () => k());
      if (sc.vars.has(lhs.name)) this.fail(`var ${lhs.name} is assigned above`, lhs.at);
      if (lhs.name === "input" || lhs.name === "data") this.fail(`${lhs.name} can't be assigned`, lhs.at);
      const slot = sc.declare(lhs.name);
      const d = c.d;
      if (d)
        return (e, k) => {
          const v = d(e);
          if (v === undefined) return false;
          e.s[slot] = v;
          const r = k();
          e.s[slot] = undefined;
          return r;
        };
      return (e, k) =>
        g(e, (v) => {
          e.s[slot] = v;
          const r = k();
          e.s[slot] = undefined;
          return r;
        });
    }
    if (lhs.t !== "array" && lhs.t !== "object")
      this.fail("`:=` assigns a variable, an array or an object", lhs.at);
    const m = this.pattern(lhs, sc, true);
    return (e, k) => g(e, (v) => m(e, v, k));
  }

  /** Whether a term can bind variables when matched: a variable or a composite holding one. */
  private patternish(t: Term, sc: Scope): boolean {
    switch (t.t) {
      case "var": {
        const r = this.resolve(t.name, sc);
        return t.name === "_" || !r || r.kind === "local";
      }
      case "array":
        return t.items.some((x) => this.patternish(x, sc));
      case "object":
        return t.entries.some(([, v]) => this.patternish(v, sc));
      default:
        return false;
    }
  }

  private unify(a: Term, b: Term, sc: Scope): BGen {
    const pa = this.patternish(a, sc);
    const pb = this.patternish(b, sc);
    if (pa && pb) {
      const ma = this.pattern(a, sc, false);
      const mb = this.pattern(b, sc, false);
      const ga = this.term(a, sc);
      const gb = this.term(b, sc);
      const sa = this.slotsOf(a, sc);
      const sb = this.slotsOf(b, sc);
      return (e, k) => {
        if (sb.every((s) => e.s[s] !== undefined)) return gb(e, (v) => ma(e, v, k));
        if (sa.every((s) => e.s[s] !== undefined)) return ga(e, (v) => mb(e, v, k));
        throw new RegoError("both sides of `=` have unassigned variables", undefined, "eval");
      };
    }
    if (pa) {
      const m = this.pattern(a, sc, false);
      const g = this.term(b, sc);
      return (e, k) => g(e, (v) => m(e, v, k));
    }
    if (pb) {
      const m = this.pattern(b, sc, false);
      const g = this.term(a, sc);
      return (e, k) => g(e, (v) => m(e, v, k));
    }
    const ca = this.compile(a, sc);
    const cb = this.compile(b, sc);
    if (ca.d && cb.d) {
      const da = ca.d;
      const db = cb.d;
      return (e, k) => {
        const x = da(e);
        if (x === undefined) return false;
        const y = db(e);
        return y !== undefined && equal(x, y) ? k() : false;
      };
    }
    const ga = ca.g;
    const gb = cb.g;
    return (e, k) => ga(e, (x) => gb(e, (y) => (equal(x, y) ? k() : false)));
  }

  private slotsOf(t: Term, sc: Scope): number[] {
    switch (t.t) {
      case "var": {
        const slot = sc.lookup(t.name);
        return slot === undefined ? [] : [slot];
      }
      case "array":
        return t.items.flatMap((x) => this.slotsOf(x, sc));
      case "object":
        return t.entries.flatMap(([, v]) => this.slotsOf(v, sc));
      default:
        return [];
    }
  }

  /** A matcher that binds unassigned variables and compares everything else. */
  private pattern(t: Term, sc: Scope, declare: boolean): Match {
    switch (t.t) {
      case "var": {
        if (t.name === "_") return (_e, _v, k) => k();
        if (declare) {
          if (sc.vars.has(t.name)) this.fail(`var ${t.name} is assigned above`, t.at);
          return bindOrCompare(sc.declare(t.name));
        }
        const r = this.resolve(t.name, sc);
        if (!r) return bindOrCompare(sc.declare(t.name));
        if (r.kind === "local") return bindOrCompare(r.slot);
        const g = this.term(t, sc);
        return (e, v, k) => g(e, (x) => (equal(x, v) ? k() : false));
      }
      case "array": {
        const ms = t.items.map((x) => this.pattern(x, sc, declare));
        return (e, v, k) => {
          if (!Array.isArray(v) || v.length !== ms.length) return false;
          const step = (i: number): boolean =>
            i === ms.length ? k() : (ms[i] as Match)(e, v[i] as Value, () => step(i + 1));
          return step(0);
        };
      }
      case "object": {
        const entries = t.entries.map(([kt, vt]) => {
          const key = constOf(kt);
          if (key === undefined) this.fail("an object pattern's keys are constants", kt.at);
          return [key, this.pattern(vt, sc, declare)] as const;
        });
        return (e, v, k) => {
          if (!(v instanceof RObject) || v.size !== entries.length) return false;
          const step = (i: number): boolean => {
            if (i === entries.length) return k();
            const [key, m] = entries[i] as readonly [Value, Match];
            const x = v.get(key);
            return x === undefined ? false : m(e, x, () => step(i + 1));
          };
          return step(0);
        };
      }
      default: {
        if (declare) this.fail("`:=` assigns variables, arrays and objects of them", t.at);
        const g = this.term(t, sc);
        return (e, v, k) => g(e, (x) => (equal(x, v) ? k() : false));
      }
    }
  }

  term(t: Term, sc: Scope): Gen {
    return this.compile(t, sc).g;
  }

  /** A term, compiled once: as a generator, and directly when it can only have one value. */
  compile(t: Term, sc: Scope): C {
    const c = constOf(t);
    if (c !== undefined) return direct(() => c);
    switch (t.t) {
      case "var":
        return this.ref({ t: "ref", head: t, path: [], at: t.at }, sc);
      case "ref":
        return this.ref(t, sc);
      case "array":
      case "set": {
        const cs = t.items.map((x) => this.compile(x, sc));
        const make = t.t === "set" ? (out: Value[]): Value => RSet.of(out) : (out: Value[]): Value => out;
        const ds = dets(cs);
        if (ds)
          return direct((e) => {
            const out = evalDets(ds, e);
            return out === undefined ? undefined : make(out);
          });
        const gs = cs.map((x) => x.g);
        return gen((e, k) => {
          const out: Value[] = new Array(gs.length);
          const step = (i: number): boolean =>
            i === gs.length
              ? k(make(out.slice()))
              : (gs[i] as Gen)(e, (v) => {
                  out[i] = v;
                  return step(i + 1);
                });
          return step(0);
        });
      }
      case "object": {
        const cs = t.entries.map(([kt, vt]) => [this.compile(kt, sc), this.compile(vt, sc)] as const);
        if (cs.every(([a, b]) => a.d && b.d)) {
          const ds = cs.map(([a, b]) => [a.d as Det, b.d as Det] as const);
          return direct((e) => {
            const out = new RObject();
            for (const [dk, dv] of ds) {
              const kv = dk(e);
              if (kv === undefined) return undefined;
              const vv = dv(e);
              if (vv === undefined) return undefined;
              out.set(kv, vv);
            }
            return out;
          });
        }
        const gs = cs.map(([a, b]) => [a.g, b.g] as const);
        return gen((e, k) => {
          const out: Array<[Value, Value]> = new Array(gs.length);
          const step = (i: number): boolean => {
            if (i === gs.length) return k(RObject.of(out));
            const [gk, gv] = gs[i] as readonly [Gen, Gen];
            return gk(e, (kv) =>
              gv(e, (vv) => {
                out[i] = [kv, vv];
                return step(i + 1);
              }),
            );
          };
          return step(0);
        });
      }
      case "op": {
        const f = OPERATORS[t.op];
        if (!f) this.fail(`unknown operator ${t.op}`, t.at);
        const cl = this.compile(t.l, sc);
        const cr = this.compile(t.r, sc);
        const op = f as (a: Value, b: Value) => Value | undefined;
        if (cl.d && cr.d) {
          const dl = cl.d;
          const dr = cr.d;
          return direct((e) => {
            const a = dl(e);
            if (a === undefined) return undefined;
            const b = dr(e);
            return b === undefined ? undefined : op(a, b);
          });
        }
        const gl = cl.g;
        const gr = cr.g;
        return gen((e, k) =>
          gl(e, (a) =>
            gr(e, (b) => {
              const r = op(a, b);
              return r === undefined ? false : k(r);
            }),
          ),
        );
      }
      case "in": {
        const cv = this.compile(t.value, sc);
        const cc = this.compile(t.coll, sc);
        if (t.key) {
          const ck = this.compile(t.key, sc);
          const ds = dets([ck, cv, cc]);
          if (ds) {
            const [dk, dv, dc] = ds as [Det, Det, Det];
            return direct((e) => {
              const kk = dk(e);
              if (kk === undefined) return undefined;
              const v = dv(e);
              if (v === undefined) return undefined;
              const c = dc(e);
              return c === undefined ? undefined : memberKV(kk, v, c);
            });
          }
          const [gk, gv, gc] = [ck.g, cv.g, cc.g];
          return gen((e, k) => gk(e, (kk) => gv(e, (v) => gc(e, (c) => k(memberKV(kk, v, c))))));
        }
        if (cv.d && cc.d) {
          const dv = cv.d;
          const dc = cc.d;
          return direct((e) => {
            const v = dv(e);
            if (v === undefined) return undefined;
            const c = dc(e);
            return c === undefined ? undefined : member(v, c);
          });
        }
        const [gv, gc] = [cv.g, cc.g];
        return gen((e, k) => gv(e, (v) => gc(e, (c) => k(member(v, c)))));
      }
      case "call":
        return this.call(t, sc);
      case "arraycomp": {
        const inner = new Scope(sc.frame, sc);
        const body = this.body(t.body, inner);
        const head = this.compile(t.head, inner);
        const hd = head.d;
        const hg = head.g;
        return direct((e) => {
          const out: Value[] = [];
          if (hd)
            body(e, () => {
              const v = hd(e);
              if (v !== undefined) out.push(v);
              return false;
            });
          else
            body(e, () =>
              hg(e, (v) => {
                out.push(v);
                return false;
              }),
            );
          return out;
        });
      }
      case "setcomp": {
        const inner = new Scope(sc.frame, sc);
        const body = this.body(t.body, inner);
        const head = this.compile(t.head, inner);
        const hd = head.d;
        const hg = head.g;
        return direct((e) => {
          const out = new RSet();
          if (hd)
            body(e, () => {
              const v = hd(e);
              if (v !== undefined) out.add(v);
              return false;
            });
          else
            body(e, () =>
              hg(e, (v) => {
                out.add(v);
                return false;
              }),
            );
          return out;
        });
      }
      case "objcomp": {
        const inner = new Scope(sc.frame, sc);
        const body = this.body(t.body, inner);
        const gk = this.term(t.key, inner);
        const gv = this.term(t.value, inner);
        return direct((e) => {
          const out = new RObject();
          body(e, () =>
            gk(e, (kv) =>
              gv(e, (vv) => {
                const prev = out.get(kv);
                if (prev !== undefined && !equal(prev, vv))
                  throw new RegoError(
                    `object comprehension: two values for key ${format(kv)}`,
                    undefined,
                    "eval",
                  );
                out.set(kv, vv);
                return false;
              }),
            ),
          );
          return out;
        });
      }
      default:
        return this.fail("unexpected term", (t as { at: Loc }).at);
    }
  }

  /** `x.a[b]`, `input.a`, `data.p.r` and `p.r` (a rule): a direct read unless the path iterates. */
  private ref(t: Extract<Term, { t: "ref" }>, sc: Scope): C {
    const head = t.head;
    let rest = t.path;
    let base: C;
    if (head.t === "var") {
      if (head.name === "_") this.fail("`_` can't be used as a value", head.at);
      const r = this.resolve(head.name, sc);
      if (!r) this.fail(`var ${head.name} is unsafe: nothing assigns it before this point`, head.at);
      if ((r as Resolved).kind === "local") {
        const slot = (r as { slot: number }).slot;
        const name = head.name;
        base = direct((e) => {
          const v = e.s[slot];
          if (v === undefined) throw unsafe(name);
          return v;
        });
      } else {
        const res = r as { kind: "input" | "data"; path: string[] };
        const path = [...res.path];
        let i = 0;
        while (i < rest.length) {
          const p = rest[i] as Term;
          if (p.t !== "scalar" || typeof p.v !== "string") break;
          path.push(p.v);
          i++;
        }
        rest = rest.slice(i);
        if (res.kind === "input") base = direct((e) => walkStatic(e.c.input, path));
        else {
          const at = this.prog.locate(path);
          if ("group" in at && at.group.ruleKind === "function" && rest.length === 0 && at.rest.length === 0)
            this.fail(`${path.join(".")} is a function: call it`, head.at);
          const prog = this.prog;
          base = direct((e) => (e.c.overrides ? prog.readData(e.c, path) : prog.readAt(e.c, at)));
        }
      }
    } else base = this.compile(head, sc);
    if (rest.length === 0) return base;
    const steps = rest.map((p) => this.step(p, sc));
    const bd = base.d;
    if (bd && steps.every((s) => s.c?.d)) {
      const sds = steps.map((s) => (s.c as C).d as Det);
      return direct((e) => {
        let v = bd(e);
        for (let i = 0; i < sds.length && v !== undefined; i++) {
          const key = (sds[i] as Det)(e);
          if (key === undefined) return undefined;
          v = index(v, key);
        }
        return v;
      });
    }
    const walk = (e: Env, v: Value, i: number, k: K): boolean => {
      if (i === steps.length) return k(v);
      const st = steps[i] as Step;
      if (st.slot !== undefined) {
        const slot = st.slot;
        const bound = e.s[slot];
        if (bound === undefined)
          return iterate(e.c, v, (key, val) => {
            e.s[slot] = key;
            const r = walk(e, val, i + 1, k);
            e.s[slot] = undefined;
            return r;
          });
        const next = index(v, bound);
        return next === undefined ? false : walk(e, next, i + 1, k);
      }
      return (st.c as C).g(e, (key) => {
        const next = index(v, key);
        return next === undefined ? false : walk(e, next, i + 1, k);
      });
    };
    const bg = base.g;
    return gen((e, k) => bg(e, (v) => walk(e, v, 0, k)));
  }

  /** A path element: a value, or a variable that iterates when it's unassigned. */
  private step(p: Term, sc: Scope): Step {
    if (p.t === "var") {
      if (p.name === "_") return { slot: sc.fresh() };
      const r = this.resolve(p.name, sc);
      if (!r) return { slot: sc.declare(p.name) };
      if (r.kind === "local") return { slot: r.slot };
    }
    return { c: this.compile(p, sc) };
  }

  private call(t: Extract<Term, { t: "call" }>, sc: Scope): C {
    const name = t.fn.join(".");
    if (name === "print") return gen(this.print(t, sc));
    const cs = t.args.map((a) => this.compile(a, sc));
    const ds = dets(cs);
    const evalArgs = argsOf(cs.map((x) => x.g));
    const user = this.functionGroup(t.fn, sc);
    if (user === "rule") this.fail(`${name} is a rule, not a function`, t.at);
    if (user) {
      if (user.arity !== cs.length)
        this.fail(
          `${name} takes ${user.arity} argument${user.arity === 1 ? "" : "s"}, not ${cs.length}`,
          t.at,
        );
      const prog = this.prog;
      if (ds)
        return direct((e) => {
          const vals = evalDets(ds, e);
          return vals === undefined ? undefined : prog.call(e.c, user, vals);
        });
      return gen((e, k) =>
        evalArgs(e, (vals) => {
          const r = prog.call(e.c, user, vals);
          return r === undefined ? false : k(r);
        }),
      );
    }
    const b = BUILTINS.get(name);
    if (!b) this.fail(`undefined function ${name}`, t.at);
    const { arity, fn } = b as { arity: number; fn: (a: Value[], c: Ctx) => Value | undefined };
    if (arity >= 0 && arity !== cs.length)
      this.fail(`${name} takes ${arity} argument${arity === 1 ? "" : "s"}, not ${cs.length}`, t.at);
    if (ds)
      return direct((e) => {
        const vals = evalDets(ds, e);
        return vals === undefined ? undefined : fn(vals, e.c);
      });
    return gen((e, k) =>
      evalArgs(e, (vals) => {
        const r = fn(vals, e.c);
        return r === undefined ? false : k(r);
      }),
    );
  }

  /** A function rule named by `f`, `alias.f` or `data.pkg.f`. */
  private functionGroup(fn: string[], sc: Scope): Group | "rule" | undefined {
    let path: string[] | undefined;
    const [head, ...rest] = fn as [string, ...string[]];
    if (sc.lookup(head) !== undefined) return undefined;
    if (rest.length === 0) path = [...this.pkgPath, head];
    else if (head === "data") path = rest;
    else {
      const alias = this.aliases.get(head);
      if (alias && alias[0] === "data") path = [...alias.slice(1), ...rest];
    }
    if (!path) return undefined;
    const at = this.prog.locate(path);
    if (!("group" in at) || at.rest.length > 0) return undefined;
    if (at.group.ruleKind !== "function") return BUILTINS.has(fn.join(".")) ? undefined : "rule";
    return at.group;
  }

  /** print(...): every operand, `<undefined>` for one with no value; always true. */
  private print(t: Extract<Term, { t: "call" }>, sc: Scope): Gen {
    const args = t.args.map((a) => this.term(a, sc));
    return (e, k) => {
      const parts = args.map((g) => {
        const vals: string[] = [];
        g(e, (v) => {
          vals.push(typeof v === "string" ? v : format(v));
          return false;
        });
        return vals.length === 0 ? "<undefined>" : vals.join(" ");
      });
      e.c.prints.push(parts.join(" "));
      return k(true);
    };
  }
}

interface Step {
  slot?: number | undefined;
  c?: C | undefined;
}

const gen = (g: Gen): C => ({ g });

/** A direct evaluation, with the generator that calls its continuation once (or not at all). */
const direct = (d: Det): C => ({
  d,
  g: (e, k) => {
    const v = d(e);
    return v === undefined ? false : k(v);
  },
});

const dets = (cs: C[]): Det[] | undefined => (cs.every((c) => c.d) ? cs.map((c) => c.d as Det) : undefined);

function evalDets(ds: Det[], e: Env): Value[] | undefined {
  const out: Value[] = new Array(ds.length);
  for (let i = 0; i < ds.length; i++) {
    const v = (ds[i] as Det)(e);
    if (v === undefined) return undefined;
    out[i] = v;
  }
  return out;
}

function bindOrCompare(slot: number): Match {
  return (e, v, k) => {
    const cur = e.s[slot];
    if (cur === undefined) {
      e.s[slot] = v;
      const r = k();
      e.s[slot] = undefined;
      return r;
    }
    return equal(cur, v) ? k() : false;
  };
}

/** Evaluates a call's arguments, each solution of them in turn (fixed arities without a loop). */
function argsOf(args: Gen[]): (e: Env, k: (vals: Value[]) => boolean) => boolean {
  const [a0, a1, a2] = args as [Gen, Gen, Gen];
  switch (args.length) {
    case 0:
      return (_, k) => k([]);
    case 1:
      return (e, k) => a0(e, (v0) => k([v0]));
    case 2:
      return (e, k) => a0(e, (v0) => a1(e, (v1) => k([v0, v1])));
    case 3:
      return (e, k) => a0(e, (v0) => a1(e, (v1) => a2(e, (v2) => k([v0, v1, v2]))));
    default:
      return (e, k) => {
        const vals: Value[] = new Array(args.length);
        const step = (i: number): boolean =>
          i === args.length
            ? k(vals.slice())
            : (args[i] as Gen)(e, (v) => {
                vals[i] = v;
                return step(i + 1);
              });
        return step(0);
      };
  }
}
