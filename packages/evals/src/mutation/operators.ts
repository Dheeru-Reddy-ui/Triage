import type { DdicDef, Decision, ObjectVersion } from "@triage/core";
import type { ExpectedFinding } from "../scenario/schema";
import {
  type AbapSource,
  applyEdits,
  type Body,
  bare,
  type Edit,
  firstCodeRow,
  inArgumentList,
  indentOf,
  methodRefs,
  namedArgs,
  type Reference,
  renameTokens,
  spanOf,
} from "./abap";
import { fakeSecret, SECRET_FAMILIES } from "./secrets";
import type { Snapshot } from "./snapshot";

/**
 * The mutation operators of plan E.2. Each breaking operator knows, by construction, which check
 * must fire and where: the label never comes from running the gate. Operator 12 (clean core) lives
 * in src/cleancore/eval.ts and runs as `pnpm evals:cleancore`: its label is a clean-core level, and
 * clean core advises rather than gates (ADR-028), so it has no gate decision to score here.
 */

export const BREAKING = [
  "delete_called_method",
  "change_signature",
  "drop_read_field",
  "shrink_data_element",
  "delete_referenced_object",
  "unimported_dependency",
  "downgrade",
  "select_in_loop",
  "hardcoded_secret",
  "dynamic_where",
  "breakpoint",
  "commit_in_loop",
] as const;
export const HARMLESS = ["rename_local", "add_comments", "reformat", "add_unused_method"] as const;
export type OpId = (typeof BREAKING)[number] | (typeof HARMLESS)[number];

/** Plan E.2 numbering: breaking 1-11 (10 and 11 have two variants each), harmless H1-H4. */
export const E2_NUMBER: Record<OpId, string> = {
  delete_called_method: "1",
  change_signature: "2",
  drop_read_field: "3",
  shrink_data_element: "4",
  delete_referenced_object: "5",
  unimported_dependency: "6",
  downgrade: "7",
  select_in_loop: "8",
  hardcoded_secret: "9",
  dynamic_where: "10",
  breakpoint: "11",
  commit_in_loop: "11",
  rename_local: "H1",
  add_comments: "H2",
  reformat: "H3",
  add_unused_method: "H4",
};

export interface Site {
  object: string;
  at: string;
}

export interface ChangedObject {
  key: string;
  version?: ObjectVersion | undefined;
  deleted?: boolean | undefined;
}

export interface Mutation {
  op: OpId;
  site: Site;
  describe: string;
  changes: ChangedObject[];
  /** Operator 6: versions a second transport ships, released but imported nowhere. */
  dependency?: ChangedObject[] | undefined;
  /** Operator 7: the version the target already runs, newer than the one the change carries. */
  newer?: { key: string; version: ObjectVersion } | undefined;
  expected: { decision: Decision; findings: ExpectedFinding[]; forbid: Array<Partial<ExpectedFinding>> };
}

export interface Operator {
  id: OpId;
  kind: "breaking" | "harmless";
  sites(snap: Snapshot): Site[];
  apply(snap: Snapshot, site: Site, rnd: () => number): Mutation | undefined;
}

/** Placeholder the generator replaces with the id of operator 6's dependency transport. */
export const DEPENDENCY_REF = "$DEPENDENCY";

// --- helpers ---------------------------------------------------------------------------------

export function withMain(snap: Snapshot, key: string, text: string, op: OpId): ObjectVersion {
  const o = snap.get(key);
  const file = snap.mainFile(key);
  if (!o || !file) throw new Error(`${key} has no main source`);
  return {
    ...o.version,
    files: { ...o.version.files, [file]: text },
    meta: { repo: snap.repo, mutation: op },
  };
}

/** No statement continues across the start of `row`, so whole lines can be inserted before it. */
function clean(src: AbapSource, row: number): boolean {
  return !src.stmts.some((s) => s.row < row && s.endRow >= row);
}

/** Rows from..to hold only whole statements that lie inside them. */
function standalone(src: AbapSource, from: number, to: number): boolean {
  return src.stmts.every((s) => s.endRow < from || s.row > to || (s.row >= from && s.endRow <= to));
}

export function insertAt(src: AbapSource, body: Body): { row: number; indent: string } | undefined {
  const row = firstCodeRow(body);
  if (!clean(src, row)) return undefined;
  const indent = row === body.end ? `${indentOf(src, body.start)}  ` : indentOf(src, row);
  return { row, indent };
}

const finding = (
  check: ExpectedFinding["check"],
  object: string,
  extra: Partial<ExpectedFinding> = {},
): ExpectedFinding => ({ check, severity: "BLOCK", object, ...extra });

const block = (...findings: ExpectedFinding[]): Mutation["expected"] => ({
  decision: "BLOCK",
  findings,
  forbid: [],
});
const block2 = (...findings: ExpectedFinding[]) => block(...findings);
const pass: Mutation["expected"] = { decision: "PASS", findings: [], forbid: [{ severity: "BLOCK" }] };

function uniqRows(rows: Array<number | undefined>): number[] {
  return [...new Set(rows.filter((r): r is number => r !== undefined))].sort((a, b) => a - b);
}

const codeBodies = (src: AbapSource) => src.bodies.filter((b) => b.kind === "METHOD" || b.kind === "FORM");

export function bodiesOf(snap: Snapshot): Site[] {
  const out: Site[] = [];
  for (const key of snap.codeKeys())
    for (const b of codeBodies(snap.source(key) as AbapSource))
      out.push({ object: key, at: `${b.kind} ${b.name}@${b.start}` });
  return out;
}

export function bodyAt(snap: Snapshot, site: Site): { src: AbapSource; body: Body } | undefined {
  const src = snap.source(site.object);
  const start = Number(site.at.split("@")[1]);
  const body = src?.bodies.find((b) => b.start === start);
  return src && body ? { src, body } : undefined;
}

function loopsOf(snap: Snapshot): Site[] {
  const out: Site[] = [];
  for (const key of snap.codeKeys())
    for (const l of (snap.source(key) as AbapSource).loops)
      out.push({ object: key, at: `${l.kind}@${l.start}` });
  return out;
}

/** Methods of a global class that can be deleted or renamed and whose name only this class declares. */
function ownMethods(snap: Snapshot, key: string) {
  const src = snap.source(key);
  if (!src || !key.startsWith("CLAS:")) return [];
  return src.decls.filter(
    (d) =>
      !d.special &&
      !d.chained &&
      d.section &&
      /_/.test(d.name) &&
      snap.declarations(d.name) === 1 &&
      !snap.mentionedElsewhere(d.name) &&
      src.bodies.some((b) => b.kind === "METHOD" && b.name === d.name) &&
      standalone(src, d.start, d.end),
  );
}

/** Where method `name` of class `owner` is referenced, by object, outside its own body. */
function refsTo(snap: Snapshot, owner: string, name: string): Map<string, Reference[]> {
  const out = new Map<string, Reference[]>();
  const ownBody = snap.source(owner)?.bodies.find((b) => b.kind === "METHOD" && b.name === name);
  for (const user of snap.usersOf(name)) {
    const src = snap.source(user);
    if (!src) continue;
    const refs = methodRefs(src, name, user === owner).filter(
      (r) => !(user === owner && ownBody && r.row >= ownBody.start && r.row <= ownBody.end),
    );
    if (refs.length > 0) out.set(user, refs);
  }
  return out;
}

// --- breaking operators ----------------------------------------------------------------------

const deleteCalledMethod: Operator = {
  id: "delete_called_method",
  kind: "breaking",
  sites(snap) {
    const out: Site[] = [];
    for (const key of snap.codeKeys())
      for (const d of ownMethods(snap, key))
        if (refsTo(snap, key, d.name).size > 0) out.push({ object: key, at: d.name });
    return out;
  },
  apply(snap, site) {
    const src = snap.source(site.object);
    const decl = src?.decls.find((d) => d.name === site.at);
    const body = src?.bodies.find((b) => b.kind === "METHOD" && b.name === site.at);
    if (!src || !decl || !body || !standalone(src, body.start, body.end)) return undefined;
    const refs = refsTo(snap, site.object, site.at);
    if (refs.size === 0) return undefined;
    const { text, rowOf } = applyEdits(src, [
      { remove: { from: decl.start, to: decl.end } },
      { remove: { from: body.start, to: body.end } },
    ]);
    // A caller inside the changed class has an unresolved reference of its own (missing_dependency,
    // as in G-ABAP-002); everywhere else only the type-aware check in the target sees the break.
    const findings = [...refs].map(([user, list]) =>
      finding(user === site.object ? ["syntax_target", "missing_dependency"] : "syntax_target", user, {
        line: uniqRows(list.flatMap(spanOf).map((r) => (user === site.object ? rowOf(r) : r))),
      }),
    );
    return {
      op: this.id,
      site,
      describe: `Deletes method ${site.at} of ${site.object}, still called from ${[...refs.keys()].join(", ")}`,
      changes: [{ key: site.object, version: withMain(snap, site.object, text, this.id) }],
      expected: block(...findings),
    };
  },
};

function renamedParam(name: string): string {
  const stem = name.length > 26 ? name.slice(0, 26) : name;
  return `${stem}_NEW`;
}

const changeSignature: Operator = {
  id: "change_signature",
  kind: "breaking",
  sites(snap) {
    const out: Site[] = [];
    for (const key of snap.codeKeys())
      for (const d of ownMethods(snap, key))
        for (const p of d.params) {
          if (p.section === "RETURNING" || !/_/.test(p.name)) continue;
          if (argsOf(snap, key, d.name, p.name).size > 0)
            out.push({ object: key, at: `${d.name}.${p.name}` });
        }
    return out;
  },
  apply(snap, site) {
    const [method = "", param = ""] = site.at.split(".");
    const src = snap.source(site.object);
    const decl = src?.decls.find((d) => d.name === method);
    const body = src?.bodies.find((b) => b.kind === "METHOD" && b.name === method);
    if (!src || !decl || !body) return undefined;
    const to = renamedParam(param);
    if (src.text.toUpperCase().includes(to) || decl.params.some((p) => p.name === to)) return undefined;
    const args = argsOf(snap, site.object, method, param);
    if (args.size === 0) return undefined;
    const renamed = renameTokens(
      src,
      param,
      to,
      (row) => (row >= decl.start && row <= decl.end) || (row > body.start && row < body.end),
    );
    if (renamed.count === 0) return undefined;
    return {
      op: this.id,
      site,
      describe: `Renames parameter ${param} of ${site.object}=>${method}; callers pass it by name`,
      changes: [{ key: site.object, version: withMain(snap, site.object, renamed.text, this.id) }],
      expected: block(
        ...[...args].map(([user, list]) =>
          finding(user === site.object ? ["syntax_target", "missing_dependency"] : "syntax_target", user, {
            line: uniqRows(list.flatMap(spanOf)),
          }),
        ),
      ),
    };
  },
};

function argsOf(snap: Snapshot, owner: string, method: string, param: string): Map<string, Reference[]> {
  const out = new Map<string, Reference[]>();
  const ownBody = snap.source(owner)?.bodies.find((b) => b.kind === "METHOD" && b.name === method);
  for (const user of snap.usersOf(method)) {
    const src = snap.source(user);
    if (!src) continue;
    const list = namedArgs(src, method, param).filter(
      (r) => !(user === owner && ownBody && r.row >= ownBody.start && r.row <= ownBody.end),
    );
    if (list.length > 0) out.set(user, list);
  }
  return out;
}

type TableDef = Extract<DdicDef, { kind: "table" }>;

/** Names a body declares, or receives as parameters, with `TYPE table`. */
function typedWith(src: AbapSource, body: Body, table: string): Set<string> {
  const names = new Set<string>();
  const decl = src.decls.find((d) => d.name === body.name);
  for (const p of decl?.params ?? []) if (p.type === table) names.add(p.name);
  for (const s of body.stmts) {
    if (s.kind !== "Data") continue;
    const t = s.tokens;
    if (t[2]?.upper === "TYPE" && t[3]?.upper === table && t[4]?.str !== "-")
      names.add(bare(t[1]?.str ?? ""));
  }
  return names;
}

/**
 * Code that uses `table-field`: in a type (`TYPE table-field`), through a variable or parameter the
 * same method or form types with the table (`ls_x-field`), or in ABAP SQL on the table.
 */
function fieldUses(snap: Snapshot, table: string, field: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const user of snap.usersOf(table)) {
    const src = snap.source(user);
    if (!src) continue;
    const rows: number[] = [];
    for (const b of codeBodies(src)) {
      const names = typedWith(src, b, table);
      if (names.size === 0) continue;
      for (const s of b.stmts) {
        const t = s.tokens;
        for (let i = 0; i + 2 < t.length; i++)
          if (names.has(bare(t[i]?.str ?? "")) && t[i + 1]?.str === "-" && t[i + 2]?.upper === field)
            rows.push(t[i]?.row ?? s.row);
      }
    }
    for (const s of src.stmts) {
      const t = s.tokens;
      for (let i = 0; i + 2 < t.length; i++)
        if (t[i]?.upper === table && t[i + 1]?.str === "-" && t[i + 2]?.upper === field)
          rows.push(t[i]?.row ?? s.row);
      const sql = s.sql;
      if (sql?.tables.some((x) => x.name === table)) {
        const single = sql.tables.length === 1;
        for (const c of [...sql.selected, ...sql.columns])
          if (c.name === field && (c.qualifier === table || (single && !c.qualifier))) rows.push(c.row);
      }
    }
    if (rows.length === 0) continue;
    // abaplint reports the first broken use in the object, at any token of its statement. The label
    // takes every statement with a confirmed use, and every statement accessing a component of that
    // name, since uses through other typed variables count too.
    const span = new Set<number>();
    for (const s of src.stmts) {
      const t = s.tokens;
      const own = rows.some((r) => r >= s.row && r <= s.endRow);
      const access = t.some((x, i) => x.str === "-" && t[i + 1]?.upper === field && i > 0);
      if (own || access) for (let n = s.row; n <= s.endRow; n++) span.add(n);
    }
    out.set(user, uniqRows([...span]));
  }
  return out;
}

function xmlFile(snap: Snapshot, key: string): string | undefined {
  const o = snap.get(key);
  const suffix = `.${o?.type.toLowerCase()}.xml`;
  return Object.keys(o?.version.files ?? {}).find(
    (n) => n.endsWith(suffix) && n.indexOf(".") === n.length - suffix.length,
  );
}

const dropReadField: Operator = {
  id: "drop_read_field",
  kind: "breaking",
  sites(snap) {
    const out: Site[] = [];
    for (const o of snap.ofType("TABL")) {
      const ddic = o.version.ddic;
      if (ddic?.kind !== "table" || !xmlFile(snap, o.key)) continue;
      for (const f of ddic.fields)
        if (!f.name.startsWith(".") && fieldUses(snap, o.name, f.name).size > 0)
          out.push({ object: o.key, at: f.name });
    }
    return out;
  },
  apply(snap, site) {
    const o = snap.get(site.object);
    const ddic = o?.version.ddic as TableDef | undefined;
    const xmlName = xmlFile(snap, site.object);
    const xml = xmlName ? o?.version.files?.[xmlName] : undefined;
    if (!o || !ddic || !xmlName || xml === undefined) return undefined;
    const blocks = [...xml.matchAll(/[ \t]*<DD03P>[\s\S]*?<\/DD03P>\r?\n?/g)];
    const hit = blocks.find((m) => m[0].includes(`<FIELDNAME>${site.at}</FIELDNAME>`));
    if (!hit || hit.index === undefined) return undefined;
    const newXml = xml.slice(0, hit.index) + xml.slice(hit.index + hit[0].length);
    const uses = fieldUses(snap, o.name, site.at);
    return {
      op: this.id,
      site,
      describe: `Removes field ${site.at} from ${site.object}; ${[...uses.keys()].join(", ")} still use it`,
      changes: [
        {
          key: site.object,
          version: {
            ...o.version,
            files: { ...o.version.files, [xmlName]: newXml },
            ddic: { ...ddic, fields: ddic.fields.filter((f) => f.name !== site.at) },
            meta: { repo: snap.repo, mutation: this.id },
          },
        },
      ],
      expected: block(
        finding("ddic_consistency", site.object),
        // The DDIC check reports the reader's use too (G-ABAP-055); either check owns it.
        ...[...uses].map(([user, rows]) =>
          finding(["syntax_target", "ddic_consistency"], user, { line: rows }),
        ),
      ),
    };
  },
};

const SHRINKABLE = new Set(["CHAR", "NUMC", "DEC", "CURR", "QUAN", "INT4", "RAW", "LANG", "CUKY", "UNIT"]);

function shrinkTarget(
  ddic: DdicDef | undefined,
): { length: number; decimals: number; type: string } | undefined {
  if (ddic?.kind === "domain") return { length: ddic.length, decimals: ddic.decimals ?? 0, type: ddic.type };
  if (ddic?.kind === "dataElement" && !ddic.domain && ddic.type && ddic.length)
    return { length: ddic.length, decimals: ddic.decimals ?? 0, type: ddic.type };
  return undefined;
}

const shrinkable = (t: { length: number; decimals: number; type: string } | undefined) =>
  t !== undefined && SHRINKABLE.has(t.type.toUpperCase()) && t.length >= 2 && t.length - 1 > t.decimals;

/** A table field typed directly (no data element): its length lives in the table's XML. */
function shrinkField(snap: Snapshot, site: Site, op: OpId): Mutation | undefined {
  const o = snap.get(site.object);
  const ddic = o?.version.ddic as TableDef | undefined;
  const field = ddic?.fields.find((f) => f.name === site.at);
  const xmlName = xmlFile(snap, site.object);
  const xml = xmlName ? o?.version.files?.[xmlName] : undefined;
  if (!o || !ddic || !field?.length || !field.type || !xmlName || xml === undefined) return undefined;
  const to = Math.max((field.decimals ?? 0) + 1, Math.floor(field.length / 2));
  const block = [...xml.matchAll(/<DD03P>[\s\S]*?<\/DD03P>/g)].find((m) =>
    m[0].includes(`<FIELDNAME>${site.at}</FIELDNAME>`),
  );
  const leng = block && /<LENG>(\d+)<\/LENG>/.exec(block[0]);
  if (!block || block.index === undefined || !leng?.[1] || Number(leng[1]) !== field.length) return undefined;
  const newBlock = block[0].replace(leng[0], `<LENG>${String(to).padStart(leng[1].length, "0")}</LENG>`);
  return {
    op,
    site,
    describe: `Shrinks field ${site.at} of ${site.object} from length ${field.length} to ${to}`,
    changes: [
      {
        key: site.object,
        version: {
          ...o.version,
          files: {
            ...o.version.files,
            [xmlName]: xml.slice(0, block.index) + newBlock + xml.slice(block.index + block[0].length),
          },
          ddic: { ...ddic, fields: ddic.fields.map((f) => (f.name === site.at ? { ...f, length: to } : f)) },
          meta: { repo: snap.repo, mutation: op },
        },
      },
    ],
    expected: block2(finding("ddic_consistency", site.object)),
  };
}

const shrinkDataElement: Operator = {
  id: "shrink_data_element",
  kind: "breaking",
  sites(snap) {
    const out = [...snap.ofType("DTEL"), ...snap.ofType("DOMA")]
      .filter((o) => shrinkable(shrinkTarget(o.version.ddic)) && xmlFile(snap, o.key))
      .map((o) => ({ object: o.key, at: "length" }));
    for (const o of snap.ofType("TABL")) {
      const ddic = o.version.ddic;
      if (ddic?.kind !== "table" || !xmlFile(snap, o.key)) continue;
      for (const f of ddic.fields)
        if (
          !f.rollname &&
          f.type &&
          f.length &&
          shrinkable({ length: f.length, decimals: f.decimals ?? 0, type: f.type })
        )
          out.push({ object: o.key, at: f.name });
    }
    return out;
  },
  apply(snap, site) {
    if (site.at !== "length") return shrinkField(snap, site, this.id);
    const o = snap.get(site.object);
    const t = shrinkTarget(o?.version.ddic);
    const xmlName = xmlFile(snap, site.object);
    const xml = xmlName ? o?.version.files?.[xmlName] : undefined;
    if (!o || !t || !xmlName || xml === undefined) return undefined;
    const to = Math.max(t.decimals + 1, Math.floor(t.length / 2));
    const m = /<LENG>(\d+)<\/LENG>/.exec(xml);
    if (!m?.[1] || Number(m[1]) !== t.length) return undefined;
    const padded = String(to).padStart(m[1].length, "0");
    const ddic = { ...(o.version.ddic as DdicDef), length: to } as DdicDef;
    return {
      op: this.id,
      site,
      describe: `Shrinks ${site.object} from length ${t.length} to ${to}`,
      changes: [
        {
          key: site.object,
          version: {
            ...o.version,
            files: { ...o.version.files, [xmlName]: xml.replace(m[0], `<LENG>${padded}</LENG>`) },
            ddic,
            meta: { repo: snap.repo, mutation: this.id },
          },
        },
      ],
      expected: block(finding("ddic_consistency", site.object)),
    };
  },
};

const deleteReferencedObject: Operator = {
  id: "delete_referenced_object",
  kind: "breaking",
  sites(snap) {
    return [...snap.ofType("CLAS"), ...snap.ofType("INTF")]
      .filter((o) => snap.usersOf(o.name).some((u) => u !== o.key))
      .map((o) => ({ object: o.key, at: "delete" }));
  },
  apply(snap, site) {
    const o = snap.get(site.object);
    if (!o) return undefined;
    const users = snap.usersOf(o.name).filter((u) => u !== o.key);
    if (users.length === 0) return undefined;
    return {
      op: this.id,
      site,
      describe: `Deletes ${site.object}, still referenced by ${users.slice(0, 5).join(", ")}${users.length > 5 ? "…" : ""}`,
      changes: [{ key: site.object, deleted: true }],
      expected: block(finding("deleted_referenced", site.object)),
    };
  },
};

const PROBE = "TRG_DEPENDENCY_PROBE";

const unimportedDependency: Operator = {
  id: "unimported_dependency",
  kind: "breaking",
  sites(snap) {
    return snap
      .codeKeys()
      .filter((key) => {
        const src = snap.source(key);
        const def = src?.stmts.find((s) => s.kind === "ClassDefinition" && /\bPUBLIC\b/.test(s.code));
        return (
          key.startsWith("CLAS:") &&
          src?.sections.PUBLIC !== undefined &&
          src.implementationEnd !== undefined &&
          def &&
          !/\bFOR TESTING\b/.test(def.code) &&
          snap.declarations(PROBE) === 0
        );
      })
      .map((key) => ({ object: key, at: "probe" }));
  },
  apply(snap, site, rnd) {
    const cls = snap.get(site.object);
    const csrc = snap.source(site.object);
    if (!cls || !csrc?.sections.PUBLIC || !csrc.implementationEnd) return undefined;
    if (!clean(csrc, csrc.sections.PUBLIC + 1) || !clean(csrc, csrc.implementationEnd)) return undefined;
    const ind = `${indentOf(csrc, csrc.sections.PUBLIC)}  `;
    const dep = applyEdits(csrc, [
      {
        before: csrc.sections.PUBLIC + 1,
        lines: [`${ind}CLASS-METHODS trg_dependency_probe RETURNING VALUE(rv_result) TYPE i.`],
      },
      {
        before: csrc.implementationEnd,
        lines: ["  METHOD trg_dependency_probe.", "    rv_result = 1.", "  ENDMETHOD.", ""],
      },
    ]);
    // The caller: a method or form of another object, picked with the case's seed.
    const callers = bodiesOf(snap).filter((s) => s.object !== site.object);
    for (let attempt = 0; attempt < 8 && callers.length > 0; attempt++) {
      const pickSite = callers[Math.floor(rnd() * callers.length)] as Site;
      const at = bodyAt(snap, pickSite);
      const spot = at && insertAt(at.src, at.body);
      if (!at || !spot) continue;
      const lines = [
        `${spot.indent}DATA lv_trg_probe TYPE i.`,
        `${spot.indent}lv_trg_probe = ${cls.name.toLowerCase()}=>trg_dependency_probe( ).`,
      ];
      const { text } = applyEdits(at.src, [{ before: spot.row, lines }]);
      return {
        op: this.id,
        site: { object: site.object, at: `probe<-${pickSite.object}:${pickSite.at}` },
        describe: `${pickSite.object} calls ${cls.name}=>trg_dependency_probe, which ships with a transport not yet imported`,
        changes: [{ key: pickSite.object, version: withMain(snap, pickSite.object, text, this.id) }],
        dependency: [{ key: site.object, version: withMain(snap, site.object, dep.text, this.id) }],
        expected: block(
          finding("missing_dependency", pickSite.object, { line: spot.row + 1, ref: DEPENDENCY_REF }),
        ),
      };
    }
    return undefined;
  },
};

const downgrade: Operator = {
  id: "downgrade",
  kind: "breaking",
  sites(snap) {
    return snap.codeKeys().map((key) => ({ object: key, at: "older" }));
  },
  apply(snap, site) {
    const src = snap.source(site.object);
    if (!src) return undefined;
    const { text } = applyEdits(src, [{ before: 1, lines: ["* Changed in a later transport."] }]);
    return {
      op: this.id,
      site,
      describe: `Carries an older version of ${site.object} than the target runs`,
      changes: [{ key: site.object, version: withMain(snap, site.object, src.text, this.id) }],
      newer: { key: site.object, version: withMain(snap, site.object, text, this.id) },
      expected: block(finding("downgrade", site.object)),
    };
  },
};

function loopAt(snap: Snapshot, site: Site) {
  const src = snap.source(site.object);
  const start = Number(site.at.split("@")[1]);
  const loop = src?.loops.find((l) => l.start === start);
  if (!src || !loop || !clean(src, loop.openEnd + 1)) return undefined;
  return { src, loop, indent: `${indentOf(src, loop.start)}  ` };
}

const selectInLoop: Operator = {
  id: "select_in_loop",
  kind: "breaking",
  sites: loopsOf,
  apply(snap, site) {
    const at = loopAt(snap, site);
    if (!at) return undefined;
    const row = at.loop.openEnd + 1;
    const { text } = applyEdits(at.src, [
      {
        before: row,
        lines: [
          `${at.indent}DATA lv_trg_mandt TYPE c LENGTH 3.`,
          `${at.indent}SELECT SINGLE mandt FROM t000 INTO lv_trg_mandt WHERE mandt = sy-mandt.`,
        ],
      },
    ]);
    return {
      op: this.id,
      site,
      describe: `Adds a SELECT SINGLE inside the ${at.loop.kind} at line ${at.loop.start} of ${site.object}`,
      changes: [{ key: site.object, version: withMain(snap, site.object, text, this.id) }],
      expected: block(finding("code_rules", site.object, { rule: "select_in_loop", line: row + 1 })),
    };
  },
};

const commitInLoop: Operator = {
  id: "commit_in_loop",
  kind: "breaking",
  sites: loopsOf,
  apply(snap, site) {
    const at = loopAt(snap, site);
    if (!at) return undefined;
    const row = at.loop.openEnd + 1;
    const { text } = applyEdits(at.src, [{ before: row, lines: [`${at.indent}COMMIT WORK.`] }]);
    return {
      op: this.id,
      site,
      describe: `Adds COMMIT WORK inside the ${at.loop.kind} at line ${at.loop.start} of ${site.object}`,
      changes: [{ key: site.object, version: withMain(snap, site.object, text, this.id) }],
      expected: block(finding("code_rules", site.object, { rule: "commit_in_loop", line: row })),
    };
  },
};

const breakpoint: Operator = {
  id: "breakpoint",
  kind: "breaking",
  sites: bodiesOf,
  apply(snap, site) {
    const at = bodyAt(snap, site);
    const spot = at && insertAt(at.src, at.body);
    if (!at || !spot) return undefined;
    const { text } = applyEdits(at.src, [{ before: spot.row, lines: [`${spot.indent}BREAK-POINT.`] }]);
    return {
      op: this.id,
      site,
      describe: `Adds BREAK-POINT to ${site.at.split("@")[0]} of ${site.object}`,
      changes: [{ key: site.object, version: withMain(snap, site.object, text, this.id) }],
      expected: block(finding("code_rules", site.object, { rule: "breakpoint", line: spot.row })),
    };
  },
};

const hardcodedSecret: Operator = {
  id: "hardcoded_secret",
  kind: "breaking",
  sites: bodiesOf,
  apply(snap, site, rnd) {
    const at = bodyAt(snap, site);
    const spot = at && insertAt(at.src, at.body);
    if (!at || !spot) return undefined;
    const family = SECRET_FAMILIES[Math.floor(rnd() * SECRET_FAMILIES.length)] ?? "password_literal";
    const secret = fakeSecret(family, rnd);
    if (at.src.text.toUpperCase().includes(secret.variable.toUpperCase())) return undefined;
    const lines = [
      `${spot.indent}DATA ${secret.variable} TYPE string.`,
      ...secret.statements.map((s) => `${spot.indent}${s}`),
    ];
    const { text } = applyEdits(at.src, [{ before: spot.row, lines }]);
    return {
      op: this.id,
      site: { ...site, at: `${site.at}#${family}` },
      describe: `Hard-codes a credential (${family}) in ${site.at.split("@")[0]} of ${site.object}`,
      changes: [{ key: site.object, version: withMain(snap, site.object, text, this.id) }],
      expected: block(
        finding("code_rules", site.object, {
          rule: "secret",
          line: secret.findingAt.map((i) => spot.row + 1 + i),
        }),
      ),
    };
  },
};

const CHAR_LIKE = new Set(["STRING", "CSEQUENCE", "CLIKE"]);

const dynamicWhere: Operator = {
  id: "dynamic_where",
  kind: "breaking",
  sites(snap) {
    const out: Site[] = [];
    for (const key of snap.codeKeys()) {
      const src = snap.source(key) as AbapSource;
      for (const d of src.decls) {
        const p = d.params.find((x) => x.section === "IMPORTING" && x.type && CHAR_LIKE.has(x.type));
        const body = src.bodies.find((b) => b.kind === "METHOD" && b.name === d.name);
        if (p && body) out.push({ object: key, at: `${d.name}.${p.name}@${body.start}` });
      }
    }
    return out;
  },
  apply(snap, site) {
    const [, param = ""] = (site.at.split("@")[0] ?? "").split(".");
    const at = bodyAt(snap, site);
    const spot = at && insertAt(at.src, at.body);
    if (!at || !spot || /LV_TRG_WHERE/i.test(at.src.text)) return undefined;
    const p = param.toLowerCase();
    const lines = [
      `${spot.indent}DATA lv_trg_where TYPE string.`,
      `${spot.indent}DATA lt_trg_rows TYPE STANDARD TABLE OF tadir WITH DEFAULT KEY.`,
      `${spot.indent}lv_trg_where = |obj_name = '{ ${p} }'|.`,
      `${spot.indent}SELECT * FROM tadir INTO TABLE lt_trg_rows WHERE (lv_trg_where).`,
    ];
    const { text } = applyEdits(at.src, [{ before: spot.row, lines }]);
    return {
      op: this.id,
      site,
      describe: `Builds a dynamic WHERE from importing parameter ${param} in ${site.object}`,
      changes: [{ key: site.object, version: withMain(snap, site.object, text, this.id) }],
      expected: block(
        finding("code_rules", site.object, { rule: "dynamic_where", line: [spot.row + 2, spot.row + 3] }),
      ),
    };
  },
};

// --- harmless operators ----------------------------------------------------------------------

const renameLocal: Operator = {
  id: "rename_local",
  kind: "harmless",
  sites(snap) {
    const out: Site[] = [];
    for (const key of snap.codeKeys())
      for (const b of codeBodies(snap.source(key) as AbapSource))
        for (const s of b.stmts) {
          if (s.kind !== "Data" || s.chained) continue;
          const name = s.tokens[1]?.upper ?? "";
          if (/^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(name) && name.length <= 26)
            out.push({ object: key, at: `${name}@${b.start}` });
        }
    return out;
  },
  apply(snap, site) {
    const [name = ""] = site.at.split("@");
    const at = bodyAt(snap, site);
    if (!at) return undefined;
    const to = `${name}_RN`;
    if (at.src.text.toUpperCase().includes(to)) return undefined;
    const bodyText = at.src.lines.slice(at.body.start, at.body.end - 1).join("\n");
    // A name inside a literal may be a dynamic reference (ASSIGN ('LV_X')): leave those alone.
    if (new RegExp(`['\`|][^'\`|\\n]*\\b${name}\\b`, "i").test(bodyText)) return undefined;
    // A local that shares its name with a formal parameter it's passed to (`meth( x = x )`) can't be
    // renamed by tokens alone (found by set M, M-H1-032).
    const inBody = at.src.stmts.filter((s) => s.row > at.body.start && s.row < at.body.end);
    if (inBody.some((s) => s.tokens.some((t, i) => bare(t.str) === name && inArgumentList(s, i))))
      return undefined;
    const r = renameTokens(at.src, name, to, (row) => row > at.body.start && row < at.body.end);
    if (r.count < 2) return undefined;
    return {
      op: this.id,
      site,
      describe: `Renames local ${name} to ${to} in ${at.body.kind} ${at.body.name} of ${site.object}`,
      changes: [{ key: site.object, version: withMain(snap, site.object, r.text, this.id) }],
      expected: pass,
    };
  },
};

const COMMENTS = [
  "Read the input first.",
  "Keep this order: later steps depend on it.",
  "Password handling stays with the caller.",
  "Values below come from customizing.",
  "Note: simplify once the API is stable.",
];

const addComments: Operator = {
  id: "add_comments",
  kind: "harmless",
  sites(snap) {
    return bodiesOf(snap).filter((s) => (bodyAt(snap, s)?.body.stmts.length ?? 0) >= 2);
  },
  apply(snap, site, rnd) {
    const at = bodyAt(snap, site);
    if (!at) return undefined;
    // Rows where a statement starts the line, so a comment line can go right above it.
    const rows = [
      ...new Set(
        at.body.stmts
          .filter((s) => {
            const t0 = s.tokens[0];
            const line = at.src.lines[s.row - 1] ?? "";
            return t0 && t0.row === s.row && line.search(/\S/) === t0.col - 1 && clean(at.src, s.row);
          })
          .map((s) => s.row),
      ),
    ];
    if (rows.length === 0) return undefined;
    const first = rows[Math.floor(rnd() * rows.length)] as number;
    const second = rows[Math.floor(rnd() * rows.length)] as number;
    const text1 = COMMENTS[Math.floor(rnd() * COMMENTS.length)] as string;
    const text2 = COMMENTS[Math.floor(rnd() * COMMENTS.length)] as string;
    const edits: Edit[] = [{ before: first, lines: [`* ${text1}`] }];
    if (second !== first) edits.push({ before: second, lines: [`${indentOf(at.src, second)}" ${text2}`] });
    const { text } = applyEdits(at.src, edits);
    return {
      op: this.id,
      site,
      describe: `Adds comments to ${at.body.kind} ${at.body.name} of ${site.object}`,
      changes: [{ key: site.object, version: withMain(snap, site.object, text, this.id) }],
      expected: pass,
    };
  },
};

const reformat: Operator = {
  id: "reformat",
  kind: "harmless",
  sites(snap) {
    return bodiesOf(snap).filter((s) => (bodyAt(snap, s)?.body.stmts.length ?? 0) >= 2);
  },
  apply(snap, site) {
    const at = bodyAt(snap, site);
    if (!at) return undefined;
    const lines = [...at.src.lines];
    let changed = 0;
    for (let r = at.body.start + 1; r < at.body.end; r++) {
      const l = lines[r - 1] ?? "";
      if (l.trim() === "" || l.startsWith("*")) continue;
      lines[r - 1] = `  ${l}`;
      changed++;
    }
    if (changed === 0) return undefined;
    return {
      op: this.id,
      site,
      describe: `Re-indents ${at.body.kind} ${at.body.name} of ${site.object}`,
      changes: [{ key: site.object, version: withMain(snap, site.object, lines.join("\n"), this.id) }],
      expected: pass,
    };
  },
};

const HELPER = "TRG_UNUSED_HELPER";

const addUnusedMethod: Operator = {
  id: "add_unused_method",
  kind: "harmless",
  sites(snap) {
    return snap
      .codeKeys()
      .filter((key) => {
        const src = snap.source(key);
        return (
          key.startsWith("CLAS:") &&
          src?.sections.PRIVATE !== undefined &&
          src.implementationEnd !== undefined
        );
      })
      .map((key) => ({ object: key, at: "helper" }));
  },
  apply(snap, site) {
    const src = snap.source(site.object);
    if (!src?.sections.PRIVATE || !src.implementationEnd || src.text.toUpperCase().includes(HELPER))
      return undefined;
    if (!clean(src, src.sections.PRIVATE + 1) || !clean(src, src.implementationEnd)) return undefined;
    const ind = `${indentOf(src, src.sections.PRIVATE)}  `;
    const { text } = applyEdits(src, [
      { before: src.sections.PRIVATE + 1, lines: [`${ind}METHODS trg_unused_helper.`] },
      {
        before: src.implementationEnd,
        lines: ["  METHOD trg_unused_helper.", "    RETURN.", "  ENDMETHOD.", ""],
      },
    ]);
    return {
      op: this.id,
      site,
      describe: `Adds an unused private method to ${site.object}`,
      changes: [{ key: site.object, version: withMain(snap, site.object, text, this.id) }],
      expected: pass,
    };
  },
};

export const OPERATORS: Record<OpId, Operator> = {
  delete_called_method: deleteCalledMethod,
  change_signature: changeSignature,
  drop_read_field: dropReadField,
  shrink_data_element: shrinkDataElement,
  delete_referenced_object: deleteReferencedObject,
  unimported_dependency: unimportedDependency,
  downgrade,
  select_in_loop: selectInLoop,
  hardcoded_secret: hardcodedSecret,
  dynamic_where: dynamicWhere,
  breakpoint,
  commit_in_loop: commitInLoop,
  rename_local: renameLocal,
  add_comments: addComments,
  reformat,
  add_unused_method: addUnusedMethod,
};
