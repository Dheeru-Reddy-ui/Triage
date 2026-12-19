import type { DdicDef, DdicField, FuncParam, ObjectAttrs } from "@triage/core";
import { XMLParser } from "fast-xml-parser";

/**
 * Metadata from abapGit XML (`<abapGit><asx:abap><asx:values>…`): DDIC definitions, program type,
 * a transaction's program, a function group's function modules with their signatures, descriptions.
 */

export interface FunctionModule {
  name: string;
  rfc: boolean;
  description?: string | undefined;
  params: FuncParam[];
}

export interface ObjectMeta {
  ddic?: DdicDef | undefined;
  attrs?: ObjectAttrs | undefined;
  /** FUGR only. */
  functions?: FunctionModule[] | undefined;
}

const ARRAYS = new Set([
  "DD03P",
  "DD07V",
  "item",
  "RSIMP",
  "RSEXP",
  "RSCHA",
  "RSTBL",
  "RSEXC",
  "SOBJ_NAME",
  "TSTCT",
]);

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ARRAYS.has(name),
});

type Node = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const num = (v: unknown): number | undefined => {
  const s = str(v);
  if (s === undefined) return undefined;
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? n : undefined;
};
const node = (v: unknown): Node => (v && typeof v === "object" && !Array.isArray(v) ? (v as Node) : {});
const list = (v: unknown): Node[] => (Array.isArray(v) ? v.map(node) : v ? [node(v)] : []);

/** The `asx:values` node of an abapGit XML file. */
export function xmlValues(xml: string): Node {
  const doc = node(parser.parse(xml.replace(/^﻿/, "")));
  return node(node(node(doc.abapGit).abap).values);
}

function tableFields(values: Node): DdicField[] {
  return list(node(values.DD03P_TABLE).DD03P).map((f) => {
    const name = str(f.FIELDNAME) ?? "";
    if (name.startsWith(".INCLU") || name.startsWith(".APPEND")) {
      return { name: name.startsWith(".APPEND") ? ".APPEND" : ".INCLUDE", rollname: str(f.PRECFIELD) };
    }
    const field: DdicField = { name };
    const roll = str(f.ROLLNAME);
    if (roll) field.rollname = roll;
    const type = str(f.DATATYPE);
    if (type) field.type = type;
    const length = num(f.LENG);
    if (length !== undefined && length > 0) field.length = length;
    const decimals = num(f.DECIMALS);
    if (decimals !== undefined && decimals > 0) field.decimals = decimals;
    if (str(f.KEYFLAG) === "X") field.key = true;
    return field;
  });
}

function params(fm: Node): FuncParam[] {
  const out: FuncParam[] = [];
  const add = (kind: FuncParam["kind"], items: Node[], typeOf: (p: Node) => string | undefined) => {
    for (const p of items) {
      const name = str(p.PARAMETER) ?? str(p.EXCEPTION);
      if (!name) continue;
      const param: FuncParam = { kind, name };
      const type = typeOf(p);
      if (type) param.type = type;
      if (str(p.OPTIONAL) === "X") param.optional = true;
      out.push(param);
    }
  };
  const typ = (p: Node) => str(p.TYP) ?? str(p.DBFIELD);
  add("importing", list(node(fm.IMPORT).RSIMP), typ);
  add("exporting", list(node(fm.EXPORT).RSEXP), typ);
  add("changing", list(node(fm.CHANGING).RSCHA), typ);
  add("tables", list(node(fm.TABLES).RSTBL), (p) => str(p.DBSTRUCT) ?? str(p.TYP));
  add("raising", list(node(fm.EXCEPTION).RSEXC), () => undefined);
  return out;
}

/**
 * The ABAP language version abapGit records (ABAP_LANGU_VERSION in classes and interfaces,
 * ABAP_LANGUAGE_VERSION in programs): 5 is ABAP for Cloud Development, 2 ABAP for key users. Standard
 * ABAP (blank or X) is left out, as most objects have it.
 */
function languageVersion(n: Node): Pick<ObjectAttrs, "languageVersion"> {
  const raw = str(n.ABAP_LANGU_VERSION) ?? str(n.ABAP_LANGUAGE_VERSION);
  if (raw === "5") return { languageVersion: "cloud" };
  if (raw === "2") return { languageVersion: "key_user" };
  return {};
}

const PROGRAM_TYPE: Record<string, ObjectAttrs["programType"]> = {
  "1": "executable",
  I: "include",
  M: "module_pool",
};

/** Metadata of one object version from its XML file; types without a mapping give `{}`. */
export function parseMetadata(type: string, xml: string): ObjectMeta {
  const v = xmlValues(xml);
  switch (type) {
    case "TABL": {
      const head = node(v.DD02V);
      const tabclass = str(head.TABCLASS);
      return {
        ddic: {
          kind: "table",
          tabclass: tabclass as "TRANSP" | "INTTAB" | "CLUSTER" | "POOL" | "APPEND" | undefined,
          deliveryClass: str(head.CONTFLAG),
          fields: tableFields(v),
        },
        attrs: { description: str(head.DDTEXT) },
      };
    }
    case "DTEL": {
      const d = node(v.DD04V);
      return {
        ddic: {
          kind: "dataElement",
          domain: str(d.DOMNAME),
          type: str(d.DATATYPE),
          length: num(d.LENG),
          decimals: num(d.DECIMALS) || undefined,
          label: str(d.SCRTEXT_M) ?? str(d.DDTEXT),
        },
        attrs: { description: str(d.DDTEXT) },
      };
    }
    case "DOMA": {
      const d = node(v.DD01V);
      const values = list(node(v.DD07V_TAB).DD07V)
        .map((x) => str(x.DOMVALUE_L))
        .filter((x): x is string => x !== undefined);
      return {
        ddic: {
          kind: "domain",
          type: str(d.DATATYPE) ?? "CHAR",
          length: num(d.LENG) ?? 0,
          decimals: num(d.DECIMALS) || undefined,
          values: values.length > 0 ? values : undefined,
        },
        attrs: { description: str(d.DDTEXT) },
      };
    }
    case "TTYP": {
      const d = node(v.DD40V);
      return {
        ddic: { kind: "tableType", rowType: str(d.ROWTYPE) ?? str(d.DATATYPE) ?? "" },
        attrs: { description: str(d.DDTEXT) },
      };
    }
    case "PROG": {
      const dir = node(v.PROGDIR);
      const title = list(node(v.TPOOL).item).find((t) => str(t.ID) === "R");
      return {
        attrs: {
          programType: PROGRAM_TYPE[str(dir.SUBC) ?? ""],
          description: str(title?.ENTRY),
          ...languageVersion(dir),
        },
      };
    }
    case "TRAN": {
      const tstc = node(v.TSTC);
      return { attrs: { program: str(tstc.PGMNA), description: str(list(v.TSTCT)[0]?.TTEXT) } };
    }
    case "FUGR":
      return {
        attrs: { description: str(v.AREAT) },
        functions: list(node(v.FUNCTIONS).item).map((fm) => ({
          name: str(fm.FUNCNAME) ?? "",
          rfc: str(fm.REMOTE_CALL) === "R",
          description: str(fm.SHORT_TEXT),
          params: params(fm),
        })),
      };
    case "CLAS":
      return {
        attrs: { description: str(node(v.VSEOCLASS).DESCRIPT), ...languageVersion(node(v.VSEOCLASS)) },
      };
    case "INTF":
      return {
        attrs: { description: str(node(v.VSEOINTERF).DESCRIPT), ...languageVersion(node(v.VSEOINTERF)) },
      };
    case "DEVC":
      return { attrs: { description: str(node(v.DEVC).CTEXT) } };
    case "MSAG":
      return { attrs: { description: str(node(v.T100A).STEXT) } };
    case "DDLS":
      return { attrs: { description: str(node(v.DDLS).DDTEXT) } };
    default:
      return {};
  }
}
