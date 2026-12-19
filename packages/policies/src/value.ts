/**
 * Rego values: JSON's, plus sets. Objects and sets are keyed by `keyOf`: a scalar is its own key,
 * and an array, object or set its canonical form, so `{"a": 1}` and `{"a": 1}` are one set element
 * and `[1, 2]` can be an object key. Undefined is JavaScript's `undefined` and never a value.
 */

export type Scalar = null | boolean | number | string;
export type Value = Scalar | Value[] | RObject | RSet;

/** A Map key for a value (see keyOf). */
export type Key = string | number | boolean | null;

export class RSet {
  readonly m: Map<Key, Value>;
  private ordered: Value[] | undefined;
  private canon: string | undefined;
  constructor(m?: Map<Key, Value>) {
    this.m = m ?? new Map();
  }
  static of(values: Iterable<Value>): RSet {
    const s = new RSet();
    for (const v of values) s.add(v);
    return s;
  }
  add(v: Value): void {
    this.m.set(keyOf(v), v);
    this.ordered = undefined;
    this.canon = undefined;
  }
  has(v: Value): boolean {
    return this.m.has(keyOf(v));
  }
  get size(): number {
    return this.m.size;
  }
  values(): IterableIterator<Value> {
    return this.m.values();
  }
  /** The elements in Rego's order, which is the order Rego iterates them in. */
  sorted(): Value[] {
    this.ordered ??= [...this.m.values()].sort(compare);
    return this.ordered;
  }
  /** The canonical form, for keys (cached: sets aren't changed once they're values). */
  canonical(): string {
    this.canon ??= `<${[...this.m.values()].map(canon).sort().join("")}>`;
    return this.canon;
  }
}

export class RObject {
  readonly m: Map<Key, [Value, Value]>;
  private ordered: Array<[Value, Value]> | undefined;
  private canon: string | undefined;
  constructor(m?: Map<Key, [Value, Value]>) {
    this.m = m ?? new Map();
  }
  static of(entries: Iterable<[Value, Value]>): RObject {
    const o = new RObject();
    for (const [k, v] of entries) o.set(k, v);
    return o;
  }
  get(k: Value): Value | undefined {
    return this.m.get(keyOf(k))?.[1];
  }
  set(k: Value, v: Value): void {
    this.m.set(keyOf(k), [k, v]);
    this.ordered = undefined;
    this.canon = undefined;
  }
  has(k: Value): boolean {
    return this.m.has(keyOf(k));
  }
  delete(k: Value): void {
    this.m.delete(keyOf(k));
    this.ordered = undefined;
    this.canon = undefined;
  }
  get size(): number {
    return this.m.size;
  }
  entries(): IterableIterator<[Value, Value]> {
    return this.m.values();
  }
  copy(): RObject {
    return new RObject(new Map(this.m));
  }
  /** The entries by key, in Rego's order. */
  sorted(): Array<[Value, Value]> {
    this.ordered ??= [...this.m.values()].sort((x, y) => compare(x[0], y[0]));
    return this.ordered;
  }
  /** The canonical form, for keys (cached: objects aren't changed once they're values). */
  canonical(): string {
    this.canon ??= `{${[...this.m.values()]
      .map(([k, x]) => canon(k) + canon(x))
      .sort()
      .join("")}}`;
    return this.canon;
  }
}

/**
 * A Map key: unique per value, equal for equal values. Scalars are their own keys (a Map tells
 * "1", 1, true and null apart, and 0 from -0 it doesn't); arrays, objects and sets are their
 * canonical form behind a NUL, and the rare string that starts with NUL is escaped.
 */
export function keyOf(v: Value): Key {
  switch (typeof v) {
    case "string":
      return v.charCodeAt(0) === 0 ? `\u0000s${v}` : v;
    case "number":
    case "boolean":
      return v;
  }
  if (v === null) return null;
  return `\u0000c${canon(v)}`;
}

/**
 * A self-delimiting encoding, for keys only (never shown): strings length-prefixed (no escaping),
 * numbers terminated, composites bracketed, an object's entries and a set's elements sorted by
 * their encodings. Equal values encode equally; 1 and 1.0 are one number, and so are 0 and -0.
 */
function canon(v: Value): string {
  if (v === null) return "n";
  switch (typeof v) {
    case "boolean":
      return v ? "t" : "f";
    case "number":
      return `#${v === 0 ? 0 : v};`;
    case "string":
      return `"${v.length}:${v}`;
  }
  if (Array.isArray(v)) {
    let out = "[";
    for (const x of v) out += canon(x);
    return `${out}]`;
  }
  return v.canonical();
}

/** Rego's order of types: null, booleans, numbers, strings, arrays, objects, sets. */
function rank(v: Value): number {
  if (v === null) return 0;
  switch (typeof v) {
    case "boolean":
      return 1;
    case "number":
      return 2;
    case "string":
      return 3;
  }
  if (Array.isArray(v)) return 4;
  return v instanceof RObject ? 5 : 6;
}

export function compare(a: Value, b: Value): number {
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  switch (ra) {
    case 0:
      return 0;
    case 1:
      return a === b ? 0 : a ? 1 : -1;
    case 2:
      return (a as number) - (b as number);
    case 3:
      return a === b ? 0 : (a as string) < (b as string) ? -1 : 1;
    case 4: {
      const x = a as Value[];
      const y = b as Value[];
      for (let i = 0; i < Math.min(x.length, y.length); i++) {
        const c = compare(x[i] as Value, y[i] as Value);
        if (c !== 0) return c;
      }
      return x.length - y.length;
    }
    case 5: {
      const x = sortedEntries(a as RObject);
      const y = sortedEntries(b as RObject);
      for (let i = 0; i < Math.min(x.length, y.length); i++) {
        const [xk, xv] = x[i] as [Value, Value];
        const [yk, yv] = y[i] as [Value, Value];
        const c = compare(xk, yk) || compare(xv, yv);
        if (c !== 0) return c;
      }
      return x.length - y.length;
    }
    default: {
      const x = sortedValues(a as RSet);
      const y = sortedValues(b as RSet);
      for (let i = 0; i < Math.min(x.length, y.length); i++) {
        const c = compare(x[i] as Value, y[i] as Value);
        if (c !== 0) return c;
      }
      return x.length - y.length;
    }
  }
}

export function equal(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!equal(a[i] as Value, b[i] as Value)) return false;
    return true;
  }
  if (a instanceof RObject) {
    if (!(b instanceof RObject) || a.size !== b.size) return false;
    for (const [k, v] of a.m) {
      const other = b.m.get(k);
      if (!other || !equal(v[1], other[1])) return false;
    }
    return true;
  }
  if (!(b instanceof RSet) || a.size !== b.size) return false;
  for (const k of a.m.keys()) if (!b.m.has(k)) return false;
  return true;
}

export const sortedValues = (s: RSet): Value[] => s.sorted();
export const sortedEntries = (o: RObject): Array<[Value, Value]> => o.sorted();

export function typeName(v: Value): string {
  switch (rank(v)) {
    case 0:
      return "null";
    case 1:
      return "boolean";
    case 2:
      return "number";
    case 3:
      return "string";
    case 4:
      return "array";
    case 5:
      return "object";
    default:
      return "set";
  }
}

/** JSON (as JSON.parse gives it) to a Rego value. */
export function fromJS(x: unknown): Value {
  if (x === null || typeof x === "boolean" || typeof x === "string") return x;
  if (typeof x === "number") {
    if (!Number.isFinite(x)) throw new TypeError(`${x} is not a JSON number`);
    return x;
  }
  if (Array.isArray(x)) return x.map((e) => (e === undefined ? null : fromJS(e)));
  if (x instanceof RObject || x instanceof RSet) return x;
  if (x instanceof Date) return x.toISOString();
  if (typeof x === "object") {
    const o = new RObject();
    for (const k in x as Record<string, unknown>) {
      if (!Object.hasOwn(x, k)) continue;
      const v = (x as Record<string, unknown>)[k];
      if (v !== undefined) o.m.set(k.charCodeAt(0) === 0 ? `\u0000s${k}` : k, [k, fromJS(v)]);
    }
    return o;
  }
  throw new TypeError(`can't use a ${typeof x} as a Rego value`);
}

/** A Rego value as JSON: sets become sorted arrays, objects' keys strings, sorted. */
export function toJS(v: Value): unknown {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(toJS);
  if (v instanceof RSet) return sortedValues(v).map(toJS);
  const out: Record<string, unknown> = {};
  for (const [k, x] of sortedEntries(v)) out[typeof k === "string" ? k : format(k)] = toJS(x);
  return out;
}

/** How Rego prints a value: strings quoted, `{...}` for objects and sets, `set()` for the empty set. */
export function format(v: Value): string {
  if (v === null) return "null";
  switch (typeof v) {
    case "boolean":
      return String(v);
    case "number":
      return formatNumber(v);
    case "string":
      return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(format).join(", ")}]`;
  if (v instanceof RSet) return v.size === 0 ? "set()" : `{${sortedValues(v).map(format).join(", ")}}`;
  return `{${sortedEntries(v)
    .map(([k, x]) => `${format(k)}: ${format(x)}`)
    .join(", ")}}`;
}

export function formatNumber(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return n.toFixed(0);
  return String(n);
}
