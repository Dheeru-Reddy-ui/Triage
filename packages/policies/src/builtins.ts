/**
 * Rego's built-in functions that TRiage's policies use, with OPA's names and results. A wrong
 * operand type halts the evaluation with an error (OPA's strict-builtin-errors), so a typo in a
 * policy fails closed instead of silently skipping a rule.
 */
import { RegoError } from "./lexer";
import {
  compare,
  equal,
  format,
  formatNumber,
  fromJS,
  RObject,
  RSet,
  sortedEntries,
  sortedValues,
  toJS,
  typeName,
  type Value,
} from "./value";

export interface BuiltinCtx {
  nowNs: number;
  prints: string[];
}

export interface Builtin {
  /** The number of operands; -1 takes any number. */
  arity: number;
  fn: (a: Value[], c: BuiltinCtx) => Value | undefined;
}

export const BUILTINS = new Map<string, Builtin>();
const def = (name: string, arity: number, fn: Builtin["fn"]) => BUILTINS.set(name, { arity, fn });

const fail = (name: string, msg: string): never => {
  throw new RegoError(`${name}: ${msg}`);
};
const want = (name: string, i: number, v: Value | undefined, type: string): never =>
  fail(name, `operand ${i + 1} must be ${type} but got ${v === undefined ? "nothing" : typeName(v)}`);

function str(name: string, a: Value[], i: number): string {
  const v = a[i];
  return typeof v === "string" ? v : want(name, i, v, "a string");
}
function num(name: string, a: Value[], i: number): number {
  const v = a[i];
  return typeof v === "number" ? v : want(name, i, v, "a number");
}
function int(name: string, a: Value[], i: number): number {
  const v = num(name, a, i);
  return Number.isInteger(v) ? v : want(name, i, v, "an integer");
}
function arr(name: string, a: Value[], i: number): Value[] {
  const v = a[i];
  return Array.isArray(v) ? v : want(name, i, v, "an array");
}
function obj(name: string, a: Value[], i: number): RObject {
  const v = a[i];
  return v instanceof RObject ? v : want(name, i, v, "an object");
}
function set(name: string, a: Value[], i: number): RSet {
  const v = a[i];
  return v instanceof RSet ? v : want(name, i, v, "a set");
}
/** An array, or a set's elements in order. */
function coll(name: string, a: Value[], i: number): Value[] {
  const v = a[i];
  if (Array.isArray(v)) return v;
  if (v instanceof RSet) return sortedValues(v);
  return want(name, i, v, "an array or a set");
}
function strings(name: string, a: Value[], i: number): string[] {
  return coll(name, a, i).map((x) =>
    typeof x === "string" ? x : fail(name, `operand ${i + 1} must hold strings`),
  );
}

// --- Operators -------------------------------------------------------------------------------

function arith(name: string, a: Value, b: Value, f: (x: number, y: number) => number): number {
  if (typeof a !== "number") want(name, 0, a, "a number");
  if (typeof b !== "number") want(name, 1, b, "a number");
  return f(a as number, b as number);
}

export function setUnion(a: RSet, b: RSet): RSet {
  const out = new RSet(new Map(a.m));
  for (const [k, v] of b.m) out.m.set(k, v);
  return out;
}
function setIntersection(a: RSet, b: RSet): RSet {
  const out = new RSet();
  for (const [k, v] of a.m) if (b.m.has(k)) out.m.set(k, v);
  return out;
}
function setDifference(a: RSet, b: RSet): RSet {
  const out = new RSet();
  for (const [k, v] of a.m) if (!b.m.has(k)) out.m.set(k, v);
  return out;
}

export const OPERATORS: Record<string, (a: Value, b: Value) => Value | undefined> = {
  "==": (a, b) => equal(a, b),
  "!=": (a, b) => !equal(a, b),
  "<": (a, b) => compare(a, b) < 0,
  "<=": (a, b) => compare(a, b) <= 0,
  ">": (a, b) => compare(a, b) > 0,
  ">=": (a, b) => compare(a, b) >= 0,
  "+": (a, b) => arith("plus", a, b, (x, y) => x + y),
  "-": (a, b) =>
    a instanceof RSet || b instanceof RSet
      ? a instanceof RSet && b instanceof RSet
        ? setDifference(a, b)
        : fail("minus", "both operands must be sets, or both numbers")
      : arith("minus", a, b, (x, y) => x - y),
  "*": (a, b) => arith("mul", a, b, (x, y) => x * y),
  "/": (a, b) => arith("div", a, b, (x, y) => (y === 0 ? fail("div", "divide by zero") : x / y)),
  "%": (a, b) =>
    arith("rem", a, b, (x, y) => {
      if (!Number.isInteger(x) || !Number.isInteger(y)) fail("rem", "modulo on a floating-point number");
      return y === 0 ? fail("rem", "modulo by zero") : x % y;
    }),
  "&": (a, b) =>
    a instanceof RSet && b instanceof RSet
      ? setIntersection(a, b)
      : fail("and", "both operands must be sets"),
  "|": (a, b) =>
    a instanceof RSet && b instanceof RSet ? setUnion(a, b) : fail("or", "both operands must be sets"),
};

export function member(x: Value, c: Value): boolean {
  if (Array.isArray(c)) return c.some((y) => equal(x, y));
  if (c instanceof RSet) return c.has(x);
  if (c instanceof RObject) {
    for (const [, v] of c.entries()) if (equal(x, v)) return true;
  }
  return false;
}

export function memberKV(k: Value, v: Value, c: Value): boolean {
  if (Array.isArray(c)) return typeof k === "number" && c[k] !== undefined && equal(c[k] as Value, v);
  if (c instanceof RObject) {
    const x = c.get(k);
    return x !== undefined && equal(x, v);
  }
  if (c instanceof RSet) return equal(k, v) && c.has(v);
  return false;
}

def("internal.member_2", 2, (a) => member(a[0] as Value, a[1] as Value));
def("internal.member_3", 3, (a) => memberKV(a[0] as Value, a[1] as Value, a[2] as Value));

// --- Aggregates ------------------------------------------------------------------------------

def("count", 1, (a) => {
  const v = a[0] as Value;
  if (typeof v === "string") return [...v].length;
  if (Array.isArray(v)) return v.length;
  if (v instanceof RObject || v instanceof RSet) return v.size;
  return want("count", 0, v, "a string, an array, an object or a set");
});
def("sum", 1, (a) =>
  coll("sum", a, 0).reduce<number>(
    (s, x) => s + (typeof x === "number" ? x : fail("sum", "operand 1 must hold numbers")),
    0,
  ),
);
def("product", 1, (a) =>
  coll("product", a, 0).reduce<number>(
    (s, x) => s * (typeof x === "number" ? x : fail("product", "operand 1 must hold numbers")),
    1,
  ),
);
def("max", 1, (a) => {
  const xs = coll("max", a, 0);
  return xs.length === 0 ? undefined : xs.reduce((m, x) => (compare(x, m) > 0 ? x : m));
});
def("min", 1, (a) => {
  const xs = coll("min", a, 0);
  return xs.length === 0 ? undefined : xs.reduce((m, x) => (compare(x, m) < 0 ? x : m));
});
def("sort", 1, (a) => [...coll("sort", a, 0)].sort(compare));

// --- Types -----------------------------------------------------------------------------------

for (const t of ["string", "number", "boolean", "array", "object", "set", "null"])
  def(`is_${t}`, 1, (a) => typeName(a[0] as Value) === t);
def("type_name", 1, (a) => typeName(a[0] as Value));

// --- Strings ---------------------------------------------------------------------------------

def("concat", 2, (a) => strings("concat", a, 1).join(str("concat", a, 0)));
def("contains", 2, (a) => str("contains", a, 0).includes(str("contains", a, 1)));
def("startswith", 2, (a) => str("startswith", a, 0).startsWith(str("startswith", a, 1)));
def("endswith", 2, (a) => str("endswith", a, 0).endsWith(str("endswith", a, 1)));
def("lower", 1, (a) => str("lower", a, 0).toLowerCase());
def("upper", 1, (a) => str("upper", a, 0).toUpperCase());
def("split", 2, (a) => {
  const s = str("split", a, 0);
  const d = str("split", a, 1);
  return d === "" ? [...s] : s.split(d);
});
def("replace", 3, (a) =>
  str("replace", a, 0)
    .split(str("replace", a, 1))
    .join(str("replace", a, 2)),
);
def("strings.replace_n", 2, (a) => {
  let s = str("strings.replace_n", a, 1);
  for (const [k, v] of sortedEntries(obj("strings.replace_n", a, 0))) {
    if (typeof k !== "string" || typeof v !== "string")
      fail("strings.replace_n", "operand 1 must map strings to strings");
    s = s.split(k as string).join(v as string);
  }
  return s;
});
const trimSet = (s: string, cut: string, left: boolean, right: boolean): string => {
  const chars = new Set([...cut]);
  const cps = [...s];
  let i = 0;
  let j = cps.length;
  if (left) while (i < j && chars.has(cps[i] as string)) i++;
  if (right) while (j > i && chars.has(cps[j - 1] as string)) j--;
  return cps.slice(i, j).join("");
};
def("trim", 2, (a) => trimSet(str("trim", a, 0), str("trim", a, 1), true, true));
def("trim_left", 2, (a) => trimSet(str("trim_left", a, 0), str("trim_left", a, 1), true, false));
def("trim_right", 2, (a) => trimSet(str("trim_right", a, 0), str("trim_right", a, 1), false, true));
def("trim_prefix", 2, (a) => {
  const s = str("trim_prefix", a, 0);
  const p = str("trim_prefix", a, 1);
  return s.startsWith(p) ? s.slice(p.length) : s;
});
def("trim_suffix", 2, (a) => {
  const s = str("trim_suffix", a, 0);
  const p = str("trim_suffix", a, 1);
  return p !== "" && s.endsWith(p) ? s.slice(0, s.length - p.length) : s;
});
def("trim_space", 1, (a) => str("trim_space", a, 0).trim());
def("indexof", 2, (a) => {
  const s = str("indexof", a, 0);
  const i = s.indexOf(str("indexof", a, 1));
  return i < 0 ? -1 : [...s.slice(0, i)].length;
});
def("substring", 3, (a) => {
  const cps = [...str("substring", a, 0)];
  const start = int("substring", a, 1);
  const len = int("substring", a, 2);
  if (start < 0) fail("substring", "negative offset");
  return (len < 0 ? cps.slice(start) : cps.slice(start, start + len)).join("");
});
def("strings.reverse", 1, (a) => [...str("strings.reverse", a, 0)].reverse().join(""));
def("strings.count", 2, (a) => {
  const s = str("strings.count", a, 0);
  const sub = str("strings.count", a, 1);
  return sub === "" ? [...s].length + 1 : s.split(sub).length - 1;
});
const anyMatch = (name: string, a: Value[], test: (s: string, p: string) => boolean): boolean => {
  const one = (i: number) => (typeof a[i] === "string" ? [a[i] as string] : strings(name, a, i));
  const search = one(0);
  const base = one(1);
  return search.some((s) => base.some((b) => test(s, b)));
};
def("strings.any_prefix_match", 2, (a) => anyMatch("strings.any_prefix_match", a, (s, p) => s.startsWith(p)));
def("strings.any_suffix_match", 2, (a) => anyMatch("strings.any_suffix_match", a, (s, p) => s.endsWith(p)));
def("format_int", 2, (a) => {
  const base = int("format_int", a, 1);
  if (![2, 8, 10, 16].includes(base)) fail("format_int", "the base must be 2, 8, 10 or 16");
  return Math.trunc(num("format_int", a, 0)).toString(base);
});
def("sprintf", 2, (a) => sprintf(str("sprintf", a, 0), arr("sprintf", a, 1)));

/** Go's fmt verbs, as OPA's sprintf formats Rego values. */
export function sprintf(fmt: string, args: Value[]): string {
  let out = "";
  let next = 0;
  for (let i = 0; i < fmt.length; i++) {
    const c = fmt[i] as string;
    if (c !== "%") {
      out += c;
      continue;
    }
    let j = i + 1;
    let flags = "";
    while (j < fmt.length && "-+# 0".includes(fmt[j] as string)) flags += fmt[j++];
    let width = "";
    while (/[0-9]/.test(fmt[j] ?? "")) width += fmt[j++];
    let prec: number | undefined;
    if (fmt[j] === ".") {
      j++;
      let p = "";
      while (/[0-9]/.test(fmt[j] ?? "")) p += fmt[j++];
      prec = p === "" ? 0 : Number(p);
    }
    const verb = fmt[j];
    i = j;
    if (verb === undefined) {
      out += "%!(NOVERB)";
      break;
    }
    if (verb === "%") {
      out += "%";
      continue;
    }
    if (next >= args.length) {
      out += `%!${verb}(MISSING)`;
      continue;
    }
    let s = verbOf(verb, args[next++] as Value, prec, flags);
    const w = width === "" ? 0 : Number(width);
    if (s.length < w) {
      if (flags.includes("-")) s = s.padEnd(w);
      else if (flags.includes("0") && /^[-+]?[0-9]/.test(s)) {
        const sign = /^[-+]/.test(s) ? (s[0] as string) : "";
        s = sign + s.slice(sign.length).padStart(w - sign.length, "0");
      } else s = s.padStart(w);
    }
    out += s;
  }
  if (next < args.length)
    out += `%!(EXTRA ${args
      .slice(next)
      .map((a) => `${typeName(a)}=${plain(a)}`)
      .join(", ")})`;
  return out;
}

/** A value as %v prints it: strings bare, numbers without a trailing .0. */
function plain(v: Value): string {
  return typeof v === "string" ? v : typeof v === "number" ? formatNumber(v) : format(v);
}

function verbOf(verb: string, v: Value, prec: number | undefined, flags: string): string {
  const sign = (n: number, s: string) => (n >= 0 && flags.includes("+") ? `+${s}` : s);
  switch (verb) {
    case "v":
    case "s": {
      const s = plain(v);
      return prec === undefined ? s : [...s].slice(0, prec).join("");
    }
    case "q":
      return JSON.stringify(plain(v));
    case "t":
      return typeof v === "boolean" ? String(v) : `%!t(${typeName(v)}=${plain(v)})`;
    case "d":
      return typeof v === "number" && Number.isInteger(v)
        ? sign(v, v.toFixed(0))
        : `%!d(${typeName(v)}=${plain(v)})`;
    case "f":
    case "F":
      return typeof v === "number" ? sign(v, v.toFixed(prec ?? 6)) : `%!f(${typeName(v)}=${plain(v)})`;
    case "e":
      return typeof v === "number"
        ? sign(v, v.toExponential(prec ?? 6).replace(/e([+-])(\d)$/, "e$10$2"))
        : `%!e(${typeName(v)}=${plain(v)})`;
    case "g":
      return typeof v === "number"
        ? sign(v, prec === undefined ? String(v) : String(Number(v.toPrecision(prec))))
        : plain(v);
    case "x":
    case "X": {
      const s =
        typeof v === "number" && Number.isInteger(v)
          ? v.toString(16)
          : typeof v === "string"
            ? [...new TextEncoder().encode(v)].map((b) => b.toString(16).padStart(2, "0")).join("")
            : `%!x(${typeName(v)}=${plain(v)})`;
      return verb === "X" ? s.toUpperCase() : s;
    }
    case "o":
      return typeof v === "number" && Number.isInteger(v) ? v.toString(8) : `%!o(${typeName(v)}=${plain(v)})`;
    case "b":
      return typeof v === "number" && Number.isInteger(v) ? v.toString(2) : `%!b(${typeName(v)}=${plain(v)})`;
    default:
      return `%!${verb}(${typeName(v)}=${plain(v)})`;
  }
}

// --- Regular expressions and globs -----------------------------------------------------------

const regexCache = new Map<string, RegExp>();

/** RE2 (OPA's syntax) to a JavaScript RegExp: leading inline flags, \A and \z. */
function regex(name: string, pattern: string): RegExp {
  const hit = regexCache.get(pattern);
  if (hit) return hit;
  let p = pattern;
  let flags = "";
  const m = /^\(\?([imsU]+)\)/.exec(p);
  if (m) {
    for (const f of m[1] as string) {
      if (f === "U") fail(name, "the U flag isn't supported");
      flags += f;
    }
    p = p.slice(m[0].length);
  }
  p = p.replace(/(^|[^\\])\\A/g, "$1^").replace(/(^|[^\\])\\z/g, "$1$");
  let re: RegExp;
  try {
    re = new RegExp(p, flags);
  } catch {
    return fail(name, `invalid regular expression ${JSON.stringify(pattern)}`);
  }
  if (regexCache.size > 500) regexCache.clear();
  regexCache.set(pattern, re);
  return re;
}

def("regex.match", 2, (a) => regex("regex.match", str("regex.match", a, 0)).test(str("regex.match", a, 1)));
def("regex.is_valid", 1, (a) => {
  if (typeof a[0] !== "string") return false;
  try {
    regex("regex.is_valid", a[0]);
    return true;
  } catch {
    return false;
  }
});
def("regex.split", 2, (a) => str("regex.split", a, 1).split(regex("regex.split", str("regex.split", a, 0))));
def("regex.replace", 3, (a) => {
  const re = regex("regex.replace", str("regex.replace", a, 1));
  return str("regex.replace", a, 0).replace(
    new RegExp(re.source, `${re.flags}g`),
    str("regex.replace", a, 2),
  );
});
def("regex.find_n", 3, (a) => {
  const re = regex("regex.find_n", str("regex.find_n", a, 0));
  const n = int("regex.find_n", a, 2);
  const all = [...str("regex.find_n", a, 1).matchAll(new RegExp(re.source, `${re.flags}g`))].map((m) => m[0]);
  return n < 0 ? all : all.slice(0, n);
});

const globCache = new Map<string, RegExp>();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** OPA's glob syntax: `*` within delimiters, `**` across them, `?`, `[a-z]`, `[!x]`, `{a,b}`. */
export function globRegex(pattern: string, delimiters: string[] | null): RegExp {
  const d = delimiters === null ? [] : delimiters.length > 0 ? delimiters : ["."];
  const key =
    delimiters === null
      ? `n\u0000${pattern}`
      : `${d.length === 1 ? d[0] : JSON.stringify(d)}\u0000${pattern}`;
  const hit = globCache.get(key);
  if (hit) return hit;
  const one = d.length > 0 ? `[^${d.map(escapeRe).join("")}]` : "[\\s\\S]";
  let out = "^";
  let depth = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    if (c === "\\") {
      out += escapeRe(pattern[++i] ?? "\\");
    } else if (c === "*") {
      if (pattern[i + 1] === "*") {
        out += "[\\s\\S]*";
        i++;
      } else out += `${one}*`;
    } else if (c === "?") out += one;
    else if (c === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end < 0) fail("glob.match", `unclosed [ in ${JSON.stringify(pattern)}`);
      let cls = pattern.slice(i + 1, end);
      const neg = cls.startsWith("!");
      if (neg) cls = cls.slice(1);
      out += `[${neg ? "^" : ""}${cls.replace(/[\\\]^]/g, "\\$&")}]`;
      i = end;
    } else if (c === "{") {
      out += "(?:";
      depth++;
    } else if (c === "}" && depth > 0) {
      out += ")";
      depth--;
    } else if (c === "," && depth > 0) out += "|";
    else out += escapeRe(c);
  }
  if (depth > 0) fail("glob.match", `unclosed { in ${JSON.stringify(pattern)}`);
  const re = new RegExp(`${out}$`);
  if (globCache.size > 500) globCache.clear();
  globCache.set(key, re);
  return re;
}

def("glob.match", 3, (a) => {
  const pattern = str("glob.match", a, 0);
  const d = a[1];
  const delimiters = d === null ? null : strings("glob.match", a, 1);
  return globRegex(pattern, delimiters).test(str("glob.match", a, 2));
});
def("glob.quote_meta", 1, (a) => str("glob.quote_meta", a, 0).replace(/[*?\\[\]{}]/g, "\\$&"));

// --- Objects, arrays, sets -------------------------------------------------------------------

def("object.get", 3, (a) => {
  const o = obj("object.get", a, 0);
  const key = a[1] as Value;
  const dflt = a[2] as Value;
  if (Array.isArray(key)) {
    // A path, as OPA walks it: object keys, array indexes and set members; empty means the default.
    if (key.length === 0) return dflt;
    let cur: Value = o;
    for (const k of key) {
      let n: Value | undefined;
      if (cur instanceof RObject) n = cur.get(k);
      else if (Array.isArray(cur)) n = typeof k === "number" && Number.isInteger(k) ? cur[k] : undefined;
      else if (cur instanceof RSet) n = cur.has(k) ? k : undefined;
      if (n === undefined) return dflt;
      cur = n;
    }
    return cur;
  }
  const v = o.get(key);
  return v === undefined ? dflt : v;
});
def("object.keys", 1, (a) => RSet.of([...obj("object.keys", a, 0).entries()].map(([k]) => k)));

export function mergeObjects(a: RObject, b: RObject): RObject {
  const out = a.copy();
  for (const [k, v] of b.entries()) {
    const prev = out.get(k);
    out.set(k, prev instanceof RObject && v instanceof RObject ? mergeObjects(prev, v) : v);
  }
  return out;
}
def("object.union", 2, (a) => mergeObjects(obj("object.union", a, 0), obj("object.union", a, 1)));
def("object.union_n", 1, (a) =>
  arr("object.union_n", a, 0).reduce<RObject>(
    (m, x) =>
      x instanceof RObject ? mergeObjects(m, x) : fail("object.union_n", "operand 1 must hold objects"),
    new RObject(),
  ),
);
const keysOf = (name: string, a: Value[], i: number): Value[] => {
  const v = a[i];
  if (v instanceof RObject) return [...v.entries()].map(([k]) => k);
  return coll(name, a, i);
};
def("object.remove", 2, (a) => {
  const o = obj("object.remove", a, 0).copy();
  for (const k of keysOf("object.remove", a, 1)) o.delete(k);
  return o;
});
def("object.filter", 2, (a) => {
  const o = obj("object.filter", a, 0);
  const out = new RObject();
  for (const k of keysOf("object.filter", a, 1)) {
    const v = o.get(k);
    if (v !== undefined) out.set(k, v);
  }
  return out;
});
def("array.concat", 2, (a) => [...arr("array.concat", a, 0), ...arr("array.concat", a, 1)]);
def("array.slice", 3, (a) => {
  const xs = arr("array.slice", a, 0);
  const start = Math.max(0, int("array.slice", a, 1));
  const stop = Math.min(xs.length, int("array.slice", a, 2));
  return start >= stop ? [] : xs.slice(start, stop);
});
def("array.reverse", 1, (a) => [...arr("array.reverse", a, 0)].reverse());
def("union", 1, (a) => {
  let out = new RSet();
  for (const s of set("union", a, 0).values())
    out = s instanceof RSet ? setUnion(out, s) : fail("union", "operand 1 must be a set of sets");
  return out;
});
def("intersection", 1, (a) => {
  let out: RSet | undefined;
  for (const s of set("intersection", a, 0).values()) {
    if (!(s instanceof RSet)) fail("intersection", "operand 1 must be a set of sets");
    out = out ? setIntersection(out, s as RSet) : (s as RSet);
  }
  return out ?? new RSet();
});

// --- Numbers ---------------------------------------------------------------------------------

def("abs", 1, (a) => Math.abs(num("abs", a, 0)));
def("round", 1, (a) => {
  const x = num("round", a, 0);
  return Math.sign(x) * Math.round(Math.abs(x));
});
def("ceil", 1, (a) => Math.ceil(num("ceil", a, 0)));
def("floor", 1, (a) => Math.floor(num("floor", a, 0)));
def("to_number", 1, (a) => {
  const v = a[0] as Value;
  if (v === null) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    if (!/^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$/.test(v))
      fail("to_number", `invalid number ${JSON.stringify(v)}`);
    return Number(v);
  }
  return want("to_number", 0, v, "null, a boolean, a number or a string");
});
def("numbers.range", 2, (a) => {
  const x = int("numbers.range", a, 0);
  const y = int("numbers.range", a, 1);
  const n = Math.abs(y - x) + 1;
  if (n > 1_000_000) fail("numbers.range", "the range is longer than a million numbers");
  return Array.from({ length: n }, (_, i) => (x <= y ? x + i : x - i));
});

// --- Time ------------------------------------------------------------------------------------

const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?([Zz]|[+-]\d{2}:\d{2})$/;

/** Nanoseconds since the epoch. A double holds them to within a few hundred nanoseconds. */
export function parseRfc3339Ns(s: string): number {
  const m = RFC3339.exec(s);
  if (!m) return fail("time.parse_rfc3339_ns", `${JSON.stringify(s)} isn't an RFC 3339 time`);
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  if (
    mo < 1 ||
    mo > 12 ||
    d < 1 ||
    d > new Date(Date.UTC(y, mo, 0)).getUTCDate() ||
    h > 23 ||
    mi > 59 ||
    se > 59
  )
    fail("time.parse_rfc3339_ns", `${JSON.stringify(s)} isn't a valid time`);
  const tz = m[8] as string;
  const offset =
    tz === "Z" || tz === "z"
      ? 0
      : (tz[0] === "-" ? -1 : 1) * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(4, 6)));
  const ms = Date.UTC(y, mo - 1, d, h, mi, se) - offset * 60_000;
  return ms * 1e6 + Number((m[7] ?? "").padEnd(9, "0"));
}

function dateOf(name: string, a: Value[]): Date {
  let v = a[0] as Value;
  if (Array.isArray(v)) {
    const tz = v[1];
    if (tz !== undefined && tz !== "UTC" && tz !== "") fail(name, "only UTC is supported");
    v = v[0] as Value;
  }
  if (typeof v !== "number") return want(name, 0, v, "nanoseconds since the epoch");
  return new Date(Math.floor(v / 1e6));
}
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

def("time.now_ns", 0, (_a, c) => c.nowNs);
def("time.parse_rfc3339_ns", 1, (a) => parseRfc3339Ns(str("time.parse_rfc3339_ns", a, 0)));
def("time.date", 1, (a) => {
  const d = dateOf("time.date", a);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
});
def("time.clock", 1, (a) => {
  const d = dateOf("time.clock", a);
  return [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()];
});
def("time.weekday", 1, (a) => WEEKDAYS[dateOf("time.weekday", a).getUTCDay()] as string);
def("time.add_date", 4, (a) => {
  const ns = num("time.add_date", a, 0);
  const d = new Date(Math.floor(ns / 1e6));
  d.setUTCFullYear(
    d.getUTCFullYear() + int("time.add_date", a, 1),
    d.getUTCMonth() + int("time.add_date", a, 2),
    d.getUTCDate() + int("time.add_date", a, 3),
  );
  return d.getTime() * 1e6 + (ns - Math.floor(ns / 1e6) * 1e6);
});
def("time.format", 1, (a) => dateOf("time.format", a).toISOString().replace(".000Z", "Z"));

// --- Encoding and the rest -------------------------------------------------------------------

def("json.marshal", 1, (a) => JSON.stringify(toJS(a[0] as Value)));
def("json.unmarshal", 1, (a) => {
  const s = str("json.unmarshal", a, 0);
  try {
    return fromJS(JSON.parse(s));
  } catch {
    return fail("json.unmarshal", "invalid JSON");
  }
});
def("json.is_valid", 1, (a) => {
  if (typeof a[0] !== "string") return false;
  try {
    JSON.parse(a[0]);
    return true;
  } catch {
    return false;
  }
});
const utf8 = new TextEncoder();
def("base64.encode", 1, (a) => btoa(String.fromCharCode(...utf8.encode(str("base64.encode", a, 0)))));
def("base64.decode", 1, (a) => {
  try {
    const bin = atob(str("base64.decode", a, 0));
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return fail("base64.decode", "invalid base64 or UTF-8");
  }
});
def("trace", 1, (a, c) => {
  c.prints.push(str("trace", a, 0));
  return true;
});
