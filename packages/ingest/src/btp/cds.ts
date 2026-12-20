/**
 * A light CDS (CAP) reader: namespace, `using`, services and their entities, entities with keys and
 * typed elements, associations, compositions, projections and type definitions. Annotations and
 * `annotate` blocks are skipped; expressions after `on`, `default` and `where` are not interpreted.
 * Projections keep their select lists (columns, aliases, `excluding`), so a service's exposed elements
 * can be resolved. Enough for the MTA and OData contract diffs (M6), not a compiler.
 */
import type { CdsColumn, CdsElement, CdsEntity, CdsModel, CdsOperation, CdsService } from "@triage/core";

export type { CdsColumn, CdsElement, CdsEntity, CdsModel, CdsOperation, CdsService } from "@triage/core";

type Tok = { t: "id" | "str" | "num" | "p"; v: string };

export function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i] as string;
    if (/\s/.test(c)) {
      i++;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
    } else if (c === "'" || c === "`" || c === '"') {
      let j = i + 1;
      let v = "";
      while (j < n) {
        if (src[j] === c && src[j + 1] === c && c === "'") {
          v += c;
          j += 2;
          continue;
        }
        if (src[j] === c) break;
        v += src[j];
        j++;
      }
      // Double-quoted and !-delimited text are identifiers in CDS; single quotes are strings.
      out.push({ t: c === "'" || c === "`" ? "str" : "id", v });
      i = j + 1;
    } else if (c === "!" && src[i + 1] === "[") {
      const end = src.indexOf("]", i + 2);
      out.push({ t: "id", v: src.slice(i + 2, end < 0 ? n : end) });
      i = end < 0 ? n : end + 1;
    } else if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$.]/.test(src[j] as string)) j++;
      out.push({ t: "id", v: src.slice(i, j).replace(/\.$/, "") });
      i = j;
    } else if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[0-9.eE]/.test(src[j] as string)) j++;
      out.push({ t: "num", v: src.slice(i, j) });
      i = j;
    } else {
      out.push({ t: "p", v: c });
      i++;
    }
  }
  return out;
}

const OPEN: Record<string, string> = { "{": "}", "(": ")", "[": "]" };

class Reader {
  i = 0;
  constructor(readonly toks: Tok[]) {}
  peek(k = 0): Tok | undefined {
    return this.toks[this.i + k];
  }
  is(v: string, k = 0): boolean {
    const t = this.peek(k);
    return t !== undefined && t.v === v && (t.t === "p" || t.t === "id");
  }
  isWord(v: string, k = 0): boolean {
    const t = this.peek(k);
    return t?.t === "id" && t.v.toLowerCase() === v;
  }
  next(): Tok | undefined {
    return this.toks[this.i++];
  }
  eof(): boolean {
    return this.i >= this.toks.length;
  }
  /** Skips one balanced group starting at the current bracket. */
  skipGroup(): void {
    const open = this.next()?.v as string;
    const close = OPEN[open];
    let depth = 1;
    while (!this.eof() && depth > 0) {
      const t = this.next() as Tok;
      if (t.t !== "p") continue;
      if (t.v === open) depth++;
      else if (t.v === close) depth--;
    }
  }
  /** Skips to the `;` that ends this statement (or before a closing brace), across groups. */
  skipStatement(): void {
    while (!this.eof()) {
      const t = this.peek() as Tok;
      if (t.t === "p" && t.v === ";") {
        this.i++;
        return;
      }
      if (t.t === "p" && t.v === "}") return;
      if (t.t === "p" && OPEN[t.v]) this.skipGroup();
      else this.i++;
    }
  }
  /**
   * Skips a top-level definition: up to its `;`, or to the end of its first `{…}` block, since a
   * definition that ends with a block needs no `;`.
   */
  skipDefinition(): void {
    while (!this.eof()) {
      const t = this.peek() as Tok;
      if (t.t === "p" && t.v === ";") {
        this.i++;
        return;
      }
      if (t.t === "p" && t.v === "}") return;
      if (t.t === "p" && t.v === "{") {
        this.skipGroup();
        if (this.is(";")) this.i++;
        return;
      }
      if (t.t === "p" && OPEN[t.v]) this.skipGroup();
      else this.i++;
    }
  }
  /** Skips annotations: `@a`, `@a.b: value`, `@(...)`, `@a: [..]`, `@a: {..}`, `@a #q: v`. */
  skipAnnotations(): void {
    while (this.is("@")) {
      this.i++;
      if (this.is("(")) {
        this.skipGroup();
        continue;
      }
      if (this.peek()?.t === "id") this.i++;
      if (this.is("#")) this.i += 2;
      if (this.is(":")) {
        this.i++;
        if (this.peek()?.t === "p" && OPEN[(this.peek() as Tok).v]) this.skipGroup();
        else if (this.is("#")) this.i += 2;
        else if (this.is("-")) this.i += 2;
        else this.i++;
      }
    }
  }
}

const qualify = (ns: string | undefined, name: string) => (ns ? `${ns}.${name}` : name);

function readElement(r: Reader): CdsElement | undefined {
  r.skipAnnotations();
  if (r.is("}")) return undefined;
  if (r.is(";")) {
    r.i++;
    return undefined;
  }
  let key = false;
  let virtual = false;
  while (r.isWord("key") || r.isWord("virtual") || r.isWord("masked") || r.isWord("element")) {
    if (r.isWord("key")) key = true;
    if (r.isWord("virtual")) virtual = true;
    r.i++;
  }
  const nameTok = r.next();
  if (nameTok?.t !== "id") {
    r.skipStatement();
    return undefined;
  }
  r.skipAnnotations();
  if (!r.is(":")) {
    r.skipStatement();
    return { name: nameTok.v, key, type: "" };
  }
  r.i++;
  const el: CdsElement = { name: nameTok.v, key, type: "" };
  if (virtual) el.virtual = true;
  if (r.isWord("association") || r.isWord("composition")) {
    el.type = r.isWord("association") ? "Association" : "Composition";
    r.i++;
    if (r.is("[")) r.skipGroup();
    while (r.isWord("to") || r.isWord("of") || r.isWord("many") || r.isWord("one")) {
      if (r.isWord("many")) el.many = true;
      r.i++;
    }
    const target = r.next();
    if (target?.t === "id") el.target = target.v;
  } else if (r.isWord("many") || r.isWord("array")) {
    el.many = true;
    r.i++;
    if (r.isWord("of")) r.i++;
    const t = r.next();
    el.type = t?.t === "id" ? t.v : "";
  } else if (r.is("{")) {
    el.type = "struct";
    r.skipGroup();
  } else {
    const t = r.next();
    el.type = t?.t === "id" ? t.v : "";
    // A reference to another definition's element type: `managed:createdAt`.
    if (r.is(":") && r.peek(1)?.t === "id") {
      el.type += `:${(r.peek(1) as Tok).v}`;
      r.i += 2;
    }
    if (r.is("(")) {
      r.i++;
      const args: number[] = [];
      while (!r.eof() && !r.is(")")) {
        const a = r.next() as Tok;
        if (a.t === "num") args.push(Number(a.v));
      }
      r.i++;
      if (args.length > 0) el.args = args;
    }
  }
  if (tail(r, ";")) el.notNull = true;
  return el;
}

/**
 * Skips the rest of an element or parameter (defaults, enums, annotations, `on` conditions) up to its
 * end, and says whether it declares `not null`. Ends after a `;`, or before a `}` or the `stop` mark.
 */
function tail(r: Reader, stop: ";" | ","): boolean {
  let notNull = false;
  while (!r.eof()) {
    const t = r.peek() as Tok;
    if (t.t === "p" && t.v === ";") {
      r.i++;
      return notNull;
    }
    if (t.t === "p" && (t.v === "}" || t.v === ")" || (stop === "," && t.v === ","))) return notNull;
    if (r.isWord("not") && r.isWord("null", 1)) {
      notNull = true;
      r.i += 2;
    } else if (t.t === "p" && OPEN[t.v]) r.skipGroup();
    else r.i++;
  }
  return notNull;
}

/** The numbers in a `(…)` after a type: `String(10)`, `Decimal(16, 3)`. */
function typeArgs(r: Reader): number[] | undefined {
  if (!r.is("(")) return undefined;
  r.i++;
  const args: number[] = [];
  while (!r.eof() && !r.is(")")) {
    const a = r.next() as Tok;
    if (a.t === "num") args.push(Number(a.v));
  }
  r.i++;
  return args.length > 0 ? args : undefined;
}

/** `action name(p: T not null, …) returns X;` after the keyword. */
function readOperation(r: Reader, kind: "action" | "function"): CdsOperation | undefined {
  const nm = r.next();
  if (nm?.t !== "id") {
    r.skipStatement();
    return undefined;
  }
  const op: CdsOperation = { name: nm.v, kind, parameters: [] };
  if (r.is("(")) {
    r.i++;
    while (!r.eof() && !r.is(")")) {
      r.skipAnnotations();
      if (r.is(",")) {
        r.i++;
        continue;
      }
      const p = r.next();
      if (p?.t !== "id") continue;
      const el: CdsElement = { name: p.v, key: false, type: "" };
      if (r.is(":")) {
        r.i++;
        if (r.isWord("many") || r.isWord("array")) {
          el.many = true;
          r.i++;
          if (r.isWord("of")) r.i++;
        }
        const t = r.next();
        el.type = t?.t === "id" ? t.v : "";
        const args = typeArgs(r);
        if (args) el.args = args;
      }
      if (tail(r, ",")) el.notNull = true;
      op.parameters.push(el);
    }
    r.i++;
  }
  r.skipAnnotations();
  if (r.isWord("returns")) {
    r.i++;
    let many = false;
    if (r.isWord("many") || r.isWord("array")) {
      many = true;
      r.i++;
      if (r.isWord("of")) r.i++;
    }
    const t = r.next();
    const args = typeArgs(r);
    op.returns = `${many ? "many " : ""}${t?.v ?? ""}${args ? `(${args.join(",")})` : ""}`;
  }
  r.skipStatement();
  return op;
}

/** A projection's select list, from its `{`: columns, aliases, `key`, declared types, `*`. */
function readColumns(r: Reader, ent: CdsEntity): void {
  r.i++;
  const columns: CdsColumn[] = [];
  while (!r.eof() && !r.is("}")) {
    r.skipAnnotations();
    if (r.is(",")) {
      r.i++;
      continue;
    }
    if (r.is("}")) break;
    if (r.is("*")) {
      ent.wildcard = true;
      r.i++;
      continue;
    }
    const col: CdsColumn = {};
    while (r.isWord("key") || r.isWord("virtual")) {
      if (r.isWord("key")) col.key = true;
      r.i++;
    }
    // The column's tokens up to the `,` or `}` that ends it.
    const toks: Tok[] = [];
    let depth = 0;
    while (!r.eof()) {
      const t = r.peek() as Tok;
      if (depth === 0 && t.t === "p" && (t.v === "," || t.v === "}")) break;
      if (t.t === "p" && OPEN[t.v]) depth++;
      else if (t.t === "p" && (t.v === ")" || t.v === "]" || t.v === "}")) depth--;
      toks.push(t);
      r.i++;
    }
    // Split off `: Type(args)` or `: redirected to X`, then the alias after the last `as`.
    let colon = -1;
    let as = -1;
    depth = 0;
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k] as Tok;
      if (t.t === "p" && OPEN[t.v]) depth++;
      else if (t.t === "p" && (t.v === ")" || t.v === "]" || t.v === "}")) depth--;
      else if (depth === 0 && t.t === "p" && t.v === ":" && colon < 0) colon = k;
      else if (depth === 0 && t.t === "id" && t.v.toLowerCase() === "as" && colon < 0) as = k;
    }
    // Annotations written after a column (`a @title: 'x'`) end its expression.
    const at = toks.findIndex((t) => t.t === "p" && t.v === "@");
    const headEnd = Math.min(...[as, colon, at, toks.length].filter((k) => k >= 0));
    const head = toks.slice(0, headEnd);
    if (as >= 0 && toks[as + 1]?.t === "id") col.alias = (toks[as + 1] as Tok).v;
    if (head.length === 1 && head[0]?.t === "id") col.ref = head[0].v;
    if (colon >= 0) {
      const spec = toks.slice(colon + 1);
      if (spec[0]?.t === "id" && spec[0].v.toLowerCase() === "redirected") {
        const target = spec.find((t, k) => k > 1 && t.t === "id");
        if (target) col.target = target.v;
      } else if (spec[0]?.t === "id") {
        col.type = spec[0].v;
        const args = spec.filter((t) => t.t === "num").map((t) => Number(t.v));
        if (args.length > 0 && spec[1]?.v === "(") col.args = args;
      }
    }
    if (col.ref === undefined && col.alias === undefined) continue; // an expand or inline we don't read
    columns.push(col);
  }
  r.i++;
  ent.columns = columns;
}

function readEntity(r: Reader, qualified: string, aspect = false): CdsEntity {
  const ent: CdsEntity = { name: qualified, includes: [], elements: [], actions: [] };
  if (aspect) ent.aspect = true;
  r.skipAnnotations();
  if (r.is("(")) r.skipGroup(); // parameters
  if (r.is(":")) {
    r.i++;
    while (r.peek()?.t === "id") {
      ent.includes.push((r.next() as Tok).v);
      if (r.is(",")) r.i++;
      else break;
    }
  }
  if (r.isWord("as")) {
    r.i++;
    if (r.isWord("projection"))
      r.i += 2; // projection on
    else if (r.isWord("select")) r.i += 2; // select from
    const src = r.next();
    if (src?.t === "id") ent.projectionOf = src.v;
  }
  r.skipAnnotations();
  if (r.is("{")) {
    // A projection's braces list columns, not element definitions.
    if (ent.projectionOf) readColumns(r, ent);
    else {
      r.i++;
      while (!r.eof() && !r.is("}")) {
        const el = readElement(r);
        if (el) ent.elements.push(el);
      }
      r.i++;
    }
  }
  // Tail: excluding { … }, actions { … }, annotations, a where clause.
  for (;;) {
    r.skipAnnotations();
    if (r.isWord("excluding")) {
      r.i++;
      if (r.is("{")) {
        r.i++;
        const names: string[] = [];
        while (!r.eof() && !r.is("}")) {
          const t = r.next() as Tok;
          if (t.t === "id") names.push(t.v);
        }
        r.i++;
        ent.excluding = names;
      }
    } else if (r.isWord("actions")) {
      r.i++;
      if (!r.is("{")) continue;
      r.i++;
      while (!r.eof() && !r.is("}")) {
        r.skipAnnotations();
        if (r.isWord("action") || r.isWord("function")) {
          const kind = r.isWord("action") ? "action" : "function";
          r.i++;
          const op = readOperation(r, kind);
          if (op) {
            ent.actions.push(op.name);
            ent.operations ??= [];
            ent.operations.push(op);
          }
        } else r.skipStatement();
      }
      r.i++;
    } else if (
      r.isWord("where") ||
      r.isWord("group") ||
      r.isWord("order") ||
      r.isWord("having") ||
      r.isWord("limit")
    ) {
      r.skipStatement();
      return ent;
    } else break;
  }
  if (r.is(";")) r.i++;
  return ent;
}

export function parseCds(src: string): CdsModel {
  const r = new Reader(tokenize(src));
  const model: CdsModel = { using: [], entities: [], services: [], types: [] };
  const body = (ns: string | undefined, service: CdsService | undefined, endAtBrace: boolean) => {
    while (!r.eof()) {
      if (endAtBrace && r.is("}")) {
        r.i++;
        return;
      }
      r.skipAnnotations();
      if (r.isWord("namespace")) {
        r.i++;
        model.namespace = r.next()?.v;
        ns = model.namespace;
        r.skipStatement();
      } else if (r.isWord("using")) {
        r.i++;
        const names: string[] = [];
        const aliases: Record<string, string> = {};
        const one = () => {
          const t = r.next() as Tok;
          names.push(t.v);
          if (r.isWord("as")) {
            r.i++;
            const a = r.next();
            if (a?.t === "id") aliases[a.v] = t.v;
          }
        };
        if (r.is("{")) {
          r.i++;
          while (!r.eof() && !r.is("}")) {
            if (r.peek()?.t === "id") one();
            else r.i++;
          }
          r.i++;
        } else if (r.peek()?.t === "id" && !r.isWord("from")) one();
        let from: string | undefined;
        if (r.isWord("from")) {
          r.i++;
          from = r.next()?.v;
        }
        model.using.push({ names, from, ...(Object.keys(aliases).length > 0 ? { aliases } : {}) });
        r.skipStatement();
      } else if (r.isWord("service")) {
        r.i++;
        const name = qualify(ns, r.next()?.v ?? "");
        const svc: CdsService = { name, entities: [] };
        model.services.push(svc);
        r.skipAnnotations();
        if (r.isWord("with")) r.i++;
        r.skipAnnotations();
        if (r.is("{")) {
          r.i++;
          body(ns, svc, true);
        }
        if (r.is(";")) r.i++;
      } else if (r.isWord("entity") || (r.isWord("define") && r.isWord("entity", 1))) {
        if (r.isWord("define")) r.i++;
        r.i++;
        const name = r.next()?.v ?? "";
        const ent = readEntity(r, service ? `${service.name}.${name}` : qualify(ns, name));
        (service ? service.entities : model.entities).push(ent);
      } else if (r.isWord("aspect") || (r.isWord("define") && r.isWord("aspect", 1))) {
        if (r.isWord("define")) r.i++;
        r.i++;
        const name = r.next()?.v ?? "";
        model.entities.push(readEntity(r, qualify(ns, name), true));
      } else if (service && (r.isWord("action") || r.isWord("function"))) {
        const kind = r.isWord("action") ? "action" : "function";
        r.i++;
        const op = readOperation(r, kind);
        if (op) {
          service.operations ??= [];
          service.operations.push(op);
        }
      } else if (r.isWord("type") || (r.isWord("define") && r.isWord("type", 1))) {
        if (r.isWord("define")) r.i++;
        r.i++;
        const name = qualify(ns, r.next()?.v ?? "");
        r.skipAnnotations();
        let type = "";
        let args: number[] | undefined;
        if (r.is(":")) {
          r.i++;
          if (r.is("{")) type = "struct";
          else if (r.isWord("association") || r.isWord("composition")) type = (r.peek() as Tok).v;
          else {
            type = r.next()?.v ?? "";
            args = typeArgs(r);
          }
        }
        model.types.push({ name, type, ...(args ? { args } : {}) });
        r.skipDefinition();
      } else if (r.is(";")) {
        r.i++;
      } else {
        // annotate, extend, aspect, context, actions at service level and anything else.
        const at = r.i;
        r.skipDefinition();
        if (r.i === at) r.i++;
      }
    }
  };
  body(undefined, undefined, false);
  return model;
}
