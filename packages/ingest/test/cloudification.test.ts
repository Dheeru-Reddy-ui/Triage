import { describe, expect, it } from "vitest";
import {
  type CrCatalog,
  crKey,
  diffCatalogs,
  indexCatalog,
  levelOf,
  parseCrFile,
} from "../src/cr/cloudification";

const RELEASE_INFO = JSON.stringify({
  formatVersion: "1",
  objectReleaseInfo: [
    {
      tadirObject: "CLAS",
      tadirObjName: "CL_ABAP_TYPEDESCR",
      objectType: "CLAS",
      objectKey: "CL_ABAP_TYPEDESCR",
      softwareComponent: "SAP_BASIS",
      applicationComponent: "BC-ABA-LA",
      state: "released",
    },
    {
      tadirObject: "DDLS",
      tadirObjName: "I_PRODUCT",
      objectType: "CDS_STOB",
      objectKey: "I_Product",
      softwareComponent: "S4CORE",
      applicationComponent: "LO-MD-MM",
      state: "released",
    },
    {
      tadirObject: "TABL",
      tadirObjName: "MARA",
      objectType: "TABL",
      objectKey: "MARA",
      softwareComponent: "S4CORE",
      applicationComponent: "LO-MD-MM",
      state: "deprecated",
      successorClassification: "oneObject",
      successors: [
        { tadirObject: "DDLS", tadirObjName: "I_PRODUCT", objectType: "CDS_STOB", objectKey: "I_PRODUCT" },
      ],
    },
    {
      tadirObject: "TABL",
      tadirObjName: "T000",
      objectType: "TABL",
      objectKey: "T000",
      softwareComponent: "SAP_BASIS",
      applicationComponent: "BC",
      state: "deprecated",
    },
    {
      tadirObject: "TABL",
      tadirObjName: "VBAK",
      objectType: "TABL",
      objectKey: "VBAK",
      softwareComponent: "S4CORE",
      applicationComponent: "SD",
      state: "notToBeReleased",
    },
    {
      tadirObject: "X",
      tadirObjName: "Y",
      objectType: "X",
      objectKey: "Y",
      softwareComponent: "",
      applicationComponent: "",
      state: "somethingNew",
    },
  ],
});

const CLASSIFICATIONS = JSON.stringify({
  formatVersion: "2",
  objectClassifications: [
    {
      tadirObject: "FUGR",
      tadirObjName: "SUSR",
      objectType: "FUNC",
      objectKey: "BAPI_USER_GET_DETAIL",
      softwareComponent: "SAP_BASIS",
      applicationComponent: "BC-SEC",
      state: "classicAPI",
      labels: ["bapi"],
    },
    {
      tadirObject: "CLAS",
      tadirObjName: "CL_GUI_ALV_GRID",
      objectType: "CLAS",
      objectKey: "CL_GUI_ALV_GRID",
      softwareComponent: "SAP_BASIS",
      applicationComponent: "BC-SRV-ALV",
      state: "noAPI",
    },
    {
      tadirObject: "CLAS",
      tadirObjName: "CL_ABAP_TYPEDESCR",
      objectType: "CLAS",
      objectKey: "CL_ABAP_TYPEDESCR",
      softwareComponent: "SAP_BASIS",
      applicationComponent: "BC-ABA-LA",
      state: "classicAPI",
    },
  ],
});

const catalog = (
  entries = [...parseCrFile(RELEASE_INFO, "releaseInfo"), ...parseCrFile(CLASSIFICATIONS, "classifications")],
): CrCatalog => ({
  format: 1,
  commit: "c".repeat(40),
  files: [],
  entries,
});

describe("Cloudification Repository", () => {
  it("parses both file formats into TRiage keys and skips unknown states", () => {
    const info = parseCrFile(RELEASE_INFO, "releaseInfo");
    expect(info.map((e) => [e.key, e.tadir, e.state])).toEqual([
      ["CLAS:CL_ABAP_TYPEDESCR", "CLAS:CL_ABAP_TYPEDESCR", "released"],
      ["DDLS:I_PRODUCT", "DDLS:I_PRODUCT", "released"],
      ["TABL:MARA", "TABL:MARA", "deprecated"],
      ["TABL:T000", "TABL:T000", "deprecated"],
      ["TABL:VBAK", "TABL:VBAK", "notToBeReleased"],
    ]);
    expect(info[2]?.successors).toEqual([{ key: "DDLS:I_PRODUCT", tadir: "DDLS:I_PRODUCT" }]);
    const cls = parseCrFile(CLASSIFICATIONS, "classifications");
    expect(cls[0]).toMatchObject({ key: "FUNC:BAPI_USER_GET_DETAIL", tadir: "FUGR:SUSR", labels: ["bapi"] });
    expect(crKey("BADI_DEF", "x")).toBe("BADI:X");
    expect(() => parseCrFile("{}", "releaseInfo")).toThrow(/not a Cloudification/);
  });

  it("assigns clean-core levels A to D; release info wins over classifications", () => {
    const ix = indexCatalog(catalog());
    const lv = (k: string) => {
      const r = levelOf(ix, k);
      return `${r.level} ${r.state}`;
    };
    expect(lv("CLAS:CL_ABAP_TYPEDESCR")).toBe("A released");
    expect(lv("ddls:i_product")).toBe("A released");
    expect(lv("FUNC:BAPI_USER_GET_DETAIL")).toBe("B classicAPI");
    expect(lv("TABL:MARA")).toBe("B deprecated");
    expect(levelOf(ix, "TABL:MARA").successors.map((s) => s.key)).toEqual(["DDLS:I_PRODUCT"]);
    expect(lv("TABL:T000")).toBe("C deprecated");
    expect(lv("TABL:VBAK")).toBe("C notToBeReleased");
    expect(lv("TABL:ZUNKNOWN")).toBe("C unknown");
    expect(lv("CLAS:CL_GUI_ALV_GRID")).toBe("D noAPI");
  });

  it("reports what changed between two syncs", () => {
    const before = catalog();
    const after = catalog(
      before.entries
        .filter((e) => e.key !== "TABL:T000")
        .map((e) =>
          e.key === "TABL:VBAK"
            ? { ...e, state: "released" as const }
            : e.key === "TABL:MARA"
              ? { ...e, successors: [{ key: "DDLS:I_PRODUCTWD", tadir: "DDLS:I_PRODUCTWD" }] }
              : e,
        )
        .concat([{ ...before.entries[0]!, key: "CLAS:CL_NEW", tadir: "CLAS:CL_NEW" }]),
    );
    expect(diffCatalogs(before, after)).toEqual([
      { key: "CLAS:CL_NEW", to: "released" },
      { key: "TABL:MARA", from: "deprecated", to: "deprecated", successorsChanged: true },
      { key: "TABL:T000", from: "deprecated" },
      { key: "TABL:VBAK", from: "notToBeReleased", to: "released", successorsChanged: undefined },
    ]);
  });
});
