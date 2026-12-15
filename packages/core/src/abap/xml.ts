import type { DdicDef, DdicField, FuncParam } from "../model/types";

/**
 * abapGit XML for objects that scenarios describe structurally (DDIC, includes, function groups),
 * so abaplint can type-check code against them. Only the fields abaplint reads are written.
 */

const head = (serializer: string, body: string) =>
  `<?xml version="1.0" encoding="utf-8"?>
<abapGit version="v1.0.0" serializer="${serializer}" serializer_version="v1.0.0">
 <asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
  <asx:values>
${body}
  </asx:values>
 </asx:abap>
</abapGit>`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const n6 = (n: number | undefined) => String(n ?? 0).padStart(6, "0");

const INTTYPE: Record<string, string> = {
  CHAR: "C",
  CLNT: "C",
  CUKY: "C",
  UNIT: "C",
  LANG: "C",
  NUMC: "N",
  DATS: "D",
  TIMS: "T",
  DEC: "P",
  CURR: "P",
  QUAN: "P",
  INT1: "b",
  INT2: "s",
  INT4: "I",
  INT8: "8",
  FLTP: "F",
  RAW: "X",
  STRG: "g",
  STRING: "g",
  RSTR: "y",
  RAWSTRING: "y",
};

function fieldXml(f: DdicField): string {
  const parts = [`<FIELDNAME>${esc(f.name.toUpperCase())}</FIELDNAME>`];
  if (f.key) parts.push("<KEYFLAG>X</KEYFLAG>");
  if (f.name.toUpperCase() === ".INCLUDE" && f.rollname) {
    parts.push(
      `<PRECFIELD>${esc(f.rollname.toUpperCase())}</PRECFIELD>`,
      "<MASK>      S</MASK>",
      "<COMPTYPE>S</COMPTYPE>",
    );
  } else if (f.rollname) {
    parts.push(`<ROLLNAME>${esc(f.rollname.toUpperCase())}</ROLLNAME>`, "<COMPTYPE>E</COMPTYPE>");
  } else {
    const t = (f.type ?? "CHAR").toUpperCase();
    parts.push(
      `<INTTYPE>${INTTYPE[t] ?? "C"}</INTTYPE>`,
      `<DATATYPE>${esc(t)}</DATATYPE>`,
      `<LENG>${n6(f.length ?? (t === "INT4" ? 10 : 1))}</LENG>`,
    );
    if (f.decimals) parts.push(`<DECIMALS>${n6(f.decimals)}</DECIMALS>`);
    parts.push(`<MASK>  ${esc(t)}</MASK>`);
  }
  return `    <DD03P>${parts.join("")}</DD03P>`;
}

export function ddicXml(name: string, def: DdicDef, rowKind?: "S" | "E" | "R"): string {
  const N = esc(name.toUpperCase());
  switch (def.kind) {
    case "table": {
      const tabclass = def.tabclass ?? "TRANSP";
      return head(
        "LCL_OBJECT_TABL",
        `   <DD02V><TABNAME>${N}</TABNAME><DDLANGUAGE>E</DDLANGUAGE><TABCLASS>${tabclass}</TABCLASS><DDTEXT>${N}</DDTEXT><CONTFLAG>${esc(def.deliveryClass ?? "A")}</CONTFLAG><EXCLASS>1</EXCLASS></DD02V>
   <DD03P_TABLE>
${def.fields.map(fieldXml).join("\n")}
   </DD03P_TABLE>`,
      );
    }
    case "dataElement": {
      const body = def.domain
        ? `<DOMNAME>${esc(def.domain.toUpperCase())}</DOMNAME><REFKIND>D</REFKIND>`
        : `<DATATYPE>${esc((def.type ?? "CHAR").toUpperCase())}</DATATYPE><LENG>${n6(def.length ?? 1)}</LENG>${def.decimals ? `<DECIMALS>${n6(def.decimals)}</DECIMALS>` : ""}`;
      return head(
        "LCL_OBJECT_DTEL",
        `   <DD04V><ROLLNAME>${N}</ROLLNAME><DDLANGUAGE>E</DDLANGUAGE>${body}<DDTEXT>${esc(def.label ?? N)}</DDTEXT><DTELMASTER>E</DTELMASTER></DD04V>`,
      );
    }
    case "domain":
      return head(
        "LCL_OBJECT_DOMA",
        `   <DD01V><DOMNAME>${N}</DOMNAME><DDLANGUAGE>E</DDLANGUAGE><DATATYPE>${esc(def.type.toUpperCase())}</DATATYPE><LENG>${n6(def.length)}</LENG><OUTPUTLEN>${n6(def.length)}</OUTPUTLEN>${def.decimals ? `<DECIMALS>${n6(def.decimals)}</DECIMALS>` : ""}<DDTEXT>${N}</DDTEXT></DD01V>`,
      );
    case "tableType":
      return head(
        "LCL_OBJECT_TTYP",
        `   <DD40V><TYPENAME>${N}</TYPENAME><DDLANGUAGE>E</DDLANGUAGE><ROWTYPE>${esc(def.rowType.toUpperCase())}</ROWTYPE><ROWKIND>${rowKind ?? "S"}</ROWKIND><DATATYPE>STRU</DATATYPE><ACCMODE>T</ACCMODE><KEYDEF>D</KEYDEF><KEYKIND>N</KEYKIND><DDTEXT>${N}</DDTEXT></DD40V>`,
      );
  }
}

export function progXml(name: string, subc: "1" | "I" | "M"): string {
  return head(
    "LCL_OBJECT_PROG",
    `   <PROGDIR><NAME>${esc(name.toUpperCase())}</NAME><SUBC>${subc}</SUBC><RLOAD>E</RLOAD><FIXPT>X</FIXPT><UCCHECK>X</UCCHECK></PROGDIR>`,
  );
}

const PARAM_TABLE: Record<FuncParam["kind"], [string, string] | undefined> = {
  importing: ["IMPORT", "RSIMP"],
  exporting: ["EXPORT", "RSEXP"],
  changing: ["CHANGING", "RSCHA"],
  tables: ["TABLES", "RSTBL"],
  raising: ["EXCEPTION", "RSEXC"],
};

export interface FugrFunction {
  name: string;
  rfc: boolean;
  params: FuncParam[];
}

export function fugrXml(group: string, functions: readonly FugrFunction[]): string {
  const G = esc(group.toUpperCase());
  const fms = functions
    .map((f) => {
      const sections = (Object.keys(PARAM_TABLE) as FuncParam["kind"][])
        .map((kind) => {
          const ps = f.params.filter((p) => p.kind === kind);
          const tag = PARAM_TABLE[kind];
          if (ps.length === 0 || !tag) return "";
          const [outer, inner] = tag;
          const rows = ps
            .map((p) => {
              if (kind === "raising")
                return `<${inner}><EXCEPTION>${esc(p.name.toUpperCase())}</EXCEPTION></${inner}>`;
              const typ = p.type ? `<TYP>${esc(p.type.toUpperCase())}</TYP>` : "";
              const opt = p.optional ? "<OPTIONAL>X</OPTIONAL>" : "";
              const ref = kind === "tables" ? "" : "<REFERENCE>X</REFERENCE>";
              return `<${inner}><PARAMETER>${esc(p.name.toUpperCase())}</PARAMETER>${kind === "tables" ? (p.type ? `<DBSTRUCT>${esc(p.type.toUpperCase())}</DBSTRUCT>` : "") : typ}${opt}${ref}</${inner}>`;
            })
            .join("");
          return `<${outer}>${rows}</${outer}>`;
        })
        .join("");
      return `    <item><FUNCNAME>${esc(f.name.toUpperCase())}</FUNCNAME>${f.rfc ? "<REMOTE_CALL>R</REMOTE_CALL>" : ""}<SHORT_TEXT>${esc(f.name.toUpperCase())}</SHORT_TEXT>${sections}</item>`;
    })
    .join("\n");
  return head(
    "LCL_OBJECT_FUGR",
    `   <AREAT>${G}</AREAT>
   <INCLUDES><SOBJ_NAME>L${G}TOP</SOBJ_NAME><SOBJ_NAME>SAPL${G}</SOBJ_NAME></INCLUDES>
   <FUNCTIONS>
${fms}
   </FUNCTIONS>`,
  );
}
