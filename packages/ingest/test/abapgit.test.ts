import { describe, expect, it } from "vitest";
import { parseMetadata, xmlValues } from "../src/abapgit/metadata";
import { objectNameOf, packageOf, parseAbapGitPath, readLayout } from "../src/abapgit/naming";
import { ownerOfPath } from "../src/abapgit/objects";
import { DOT_ABAPGIT, xmlOf } from "./support/fixtures";

const layout = readLayout(DOT_ABAPGIT, "ZROOT");

describe("abapGit naming", () => {
  it("reads the layout, with abapGit's defaults when there is no .abapgit.xml", () => {
    expect(layout).toEqual({ startingFolder: "src/", folderLogic: "PREFIX", rootPackage: "ZROOT" });
    expect(readLayout(undefined, "Z")).toEqual({
      startingFolder: "src/",
      folderLogic: "PREFIX",
      rootPackage: "Z",
    });
    const full = readLayout("<STARTING_FOLDER>/abap</STARTING_FOLDER><FOLDER_LOGIC>FULL</FOLDER_LOGIC>", "Z");
    expect(full).toEqual({ startingFolder: "abap/", folderLogic: "FULL", rootPackage: "Z" });
    expect(readLayout("<STARTING_FOLDER>/</STARTING_FOLDER>", "Z").startingFolder).toBe("");
  });

  it("names objects, namespaces included", () => {
    expect(objectNameOf("zcl_x")).toBe("ZCL_X");
    expect(objectNameOf("#abc#cl_x")).toBe("/ABC/CL_X");
  });

  it("derives packages from folders, by prefix or in full", () => {
    expect(packageOf("", layout)).toBe("ZROOT");
    expect(packageOf("objects/core", layout)).toBe("ZROOT_OBJECTS_CORE");
    expect(packageOf("a/zsub_pkg", { ...layout, folderLogic: "FULL" })).toBe("ZSUB_PKG");
  });

  it("parses file names below the starting folder only", () => {
    expect(parseAbapGitPath("src/ui/zcl_x.clas.locals_imp.abap", layout)).toEqual({
      path: "src/ui/zcl_x.clas.locals_imp.abap",
      type: "CLAS",
      name: "ZCL_X",
      part: "locals_imp.abap",
      folder: "ui",
      file: "zcl_x.clas.locals_imp.abap",
    });
    expect(parseAbapGitPath("src/#abc#cl_y.clas.abap", layout)?.name).toBe("/ABC/CL_Y");
    expect(parseAbapGitPath("README.md", layout)).toBeUndefined();
    expect(parseAbapGitPath("test/zcl_t.clas.abap", layout)).toBeUndefined();
    expect(parseAbapGitPath("src/package.devc.xml", layout)?.name).toBe("ZROOT");
    expect(parseAbapGitPath("src/sub/package.devc.xml", layout)?.name).toBe("ZROOT_SUB");
    expect(parseAbapGitPath("src/.gitkeep", layout)).toBeUndefined();
  });
});

describe("file owners", () => {
  it("gives function modules objects of their own and keeps includes with the group", () => {
    const own = (p: string) => ownerOfPath(p, layout);
    expect(own("src/zgrp.fugr.xml")?.key).toBe("FUGR:ZGRP");
    expect(own("src/zgrp.fugr.lzgrptop.abap")?.key).toBe("FUGR:ZGRP");
    expect(own("src/zgrp.fugr.lzgrptop.xml")?.key).toBe("FUGR:ZGRP");
    expect(own("src/zgrp.fugr.saplzgrp.abap")?.key).toBe("FUGR:ZGRP");
    expect(own("src/zgrp.fugr.lzgrpf01.abap")?.key).toBe("FUGR:ZGRP");
    expect(own("src/zgrp.fugr.z_get_price.abap")).toMatchObject({
      key: "FUNC:Z_GET_PRICE",
      type: "FUNC",
      group: "ZGRP",
      fileName: "zgrp.fugr.z_get_price.abap",
    });
    expect(own("src/#ns#grp.fugr.#ns#lgrptop.abap")?.key).toBe("FUGR:/NS/GRP");
    expect(own("src/#ns#grp.fugr.#ns#fm.abap")?.key).toBe("FUNC:/NS/FM");
  });

  it("renames a folder's package.devc.xml after its package", () => {
    expect(ownerOfPath("src/ui/package.devc.xml", layout)).toMatchObject({
      key: "DEVC:ZROOT_UI",
      fileName: "zroot_ui.devc.xml",
      package: "ZROOT_UI",
    });
  });
});

describe("abapGit metadata", () => {
  it("reads a table with an include, keys and built-in types", () => {
    const xml = xmlOf(
      "LCL_OBJECT_TABL",
      `<DD02V><TABNAME>ZT</TABNAME><TABCLASS>TRANSP</TABCLASS><DDTEXT>Prices</DDTEXT><CONTFLAG>A</CONTFLAG></DD02V>
       <DD03P_TABLE>
        <DD03P><FIELDNAME>MANDT</FIELDNAME><KEYFLAG>X</KEYFLAG><ROLLNAME>MANDT</ROLLNAME></DD03P>
        <DD03P><FIELDNAME>AMOUNT</FIELDNAME><DATATYPE>DEC</DATATYPE><LENG>000015</LENG><DECIMALS>000002</DECIMALS></DD03P>
        <DD03P><FIELDNAME>.INCLUDE</FIELDNAME><PRECFIELD>ZS_ADMIN</PRECFIELD></DD03P>
        <DD03P><FIELDNAME>.INCLU--AP</FIELDNAME><PRECFIELD>ZS_MORE</PRECFIELD></DD03P>
       </DD03P_TABLE>`,
    );
    expect(parseMetadata("TABL", xml)).toEqual({
      ddic: {
        kind: "table",
        tabclass: "TRANSP",
        deliveryClass: "A",
        fields: [
          { name: "MANDT", rollname: "MANDT", key: true },
          { name: "AMOUNT", type: "DEC", length: 15, decimals: 2 },
          { name: ".INCLUDE", rollname: "ZS_ADMIN" },
          { name: ".INCLUDE", rollname: "ZS_MORE" },
        ],
      },
      attrs: { description: "Prices" },
    });
  });

  it("reads data elements, domains and table types", () => {
    const dtel = parseMetadata(
      "DTEL",
      xmlOf(
        "LCL_OBJECT_DTEL",
        "<DD04V><DOMNAME>ZD</DOMNAME><SCRTEXT_M>Amount</SCRTEXT_M><DDTEXT>Amt</DDTEXT></DD04V>",
      ),
    );
    expect(dtel.ddic).toEqual({
      kind: "dataElement",
      domain: "ZD",
      type: undefined,
      length: undefined,
      decimals: undefined,
      label: "Amount",
    });
    const doma = parseMetadata(
      "DOMA",
      xmlOf(
        "LCL_OBJECT_DOMA",
        `<DD01V><DATATYPE>CHAR</DATATYPE><LENG>000001</LENG></DD01V>
         <DD07V_TAB><DD07V><DOMVALUE_L>A</DOMVALUE_L></DD07V><DD07V><DOMVALUE_L>B</DOMVALUE_L></DD07V></DD07V_TAB>`,
      ),
    );
    expect(doma.ddic).toEqual({
      kind: "domain",
      type: "CHAR",
      length: 1,
      decimals: undefined,
      values: ["A", "B"],
    });
    const ttyp = parseMetadata("TTYP", xmlOf("LCL_OBJECT_TTYP", "<DD40V><ROWTYPE>ZS_ROW</ROWTYPE></DD40V>"));
    expect(ttyp.ddic).toEqual({ kind: "tableType", rowType: "ZS_ROW" });
  });

  it("reads the ABAP language version: ABAP for Cloud Development and for key users", () => {
    const clas = parseMetadata(
      "CLAS",
      xmlOf(
        "LCL_OBJECT_CLAS",
        "<VSEOCLASS><CLSNAME>ZCL_X</CLSNAME><ABAP_LANGU_VERSION>5</ABAP_LANGU_VERSION></VSEOCLASS>",
      ),
    );
    expect(clas.attrs?.languageVersion).toBe("cloud");
    const intf = parseMetadata(
      "INTF",
      xmlOf(
        "LCL_OBJECT_INTF",
        "<VSEOINTERF><CLSNAME>ZIF_X</CLSNAME><ABAP_LANGU_VERSION>2</ABAP_LANGU_VERSION></VSEOINTERF>",
      ),
    );
    expect(intf.attrs?.languageVersion).toBe("key_user");
    const prog = parseMetadata(
      "PROG",
      xmlOf(
        "LCL_OBJECT_PROG",
        "<PROGDIR><SUBC>1</SUBC><ABAP_LANGUAGE_VERSION>5</ABAP_LANGUAGE_VERSION></PROGDIR>",
      ),
    );
    expect(prog.attrs?.languageVersion).toBe("cloud");
    const standard = parseMetadata(
      "CLAS",
      xmlOf(
        "LCL_OBJECT_CLAS",
        "<VSEOCLASS><CLSNAME>ZCL_Y</CLSNAME><ABAP_LANGU_VERSION>X</ABAP_LANGU_VERSION></VSEOCLASS>",
      ),
    );
    expect(standard.attrs).not.toHaveProperty("languageVersion");
  });

  it("reads program type, a transaction's program and function module signatures", () => {
    expect(
      parseMetadata("PROG", xmlOf("LCL_OBJECT_PROG", "<PROGDIR><SUBC>I</SUBC></PROGDIR>")).attrs?.programType,
    ).toBe("include");
    expect(
      parseMetadata("TRAN", xmlOf("LCL_OBJECT_TRAN", "<TSTC><PGMNA>ZREP</PGMNA></TSTC>")).attrs?.program,
    ).toBe("ZREP");
    const fugr = parseMetadata(
      "FUGR",
      xmlOf(
        "LCL_OBJECT_FUGR",
        `<AREAT>Group</AREAT><FUNCTIONS><item><FUNCNAME>Z_FM</FUNCNAME><REMOTE_CALL>R</REMOTE_CALL>
          <IMPORT><RSIMP><PARAMETER>IV_A</PARAMETER><TYP>STRING</TYP><OPTIONAL>X</OPTIONAL></RSIMP></IMPORT>
          <EXPORT><RSEXP><PARAMETER>EV_B</PARAMETER><TYP>I</TYP></RSEXP></EXPORT>
          <TABLES><RSTBL><PARAMETER>T_C</PARAMETER><DBSTRUCT>ZS_C</DBSTRUCT></RSTBL></TABLES>
          <EXCEPTION><RSEXC><EXCEPTION>NOT_FOUND</EXCEPTION></RSEXC></EXCEPTION>
         </item></FUNCTIONS>`,
      ),
    );
    expect(fugr.functions).toEqual([
      {
        name: "Z_FM",
        rfc: true,
        description: undefined,
        params: [
          { kind: "importing", name: "IV_A", type: "STRING", optional: true },
          { kind: "exporting", name: "EV_B", type: "I" },
          { kind: "tables", name: "T_C", type: "ZS_C" },
          { kind: "raising", name: "NOT_FOUND" },
        ],
      },
    ]);
  });

  it("ignores a byte-order mark and answers {} for types it does not map", () => {
    expect(xmlValues("﻿<abapGit><asx:abap><asx:values><X>1</X></asx:values></asx:abap></abapGit>")).toEqual({
      X: "1",
    });
    expect(parseMetadata("W3MI", xmlOf("LCL_OBJECT_W3MI", "<X/>"))).toEqual({});
  });
});
