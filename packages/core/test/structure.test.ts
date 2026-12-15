import { describe, expect, it } from "vitest";
import type { Members } from "../src/abap/members";
import { type StructureLookup, structuralIssues } from "../src/abap/structure";

const members = (names: string[], open = false): Members => ({ names: new Set(names), open });

function lookup(tables: Record<string, string[]>, classes: Record<string, Members>): StructureLookup {
  return {
    table: (name) => (tables[name] ? members(tables[name]) : undefined),
    classMembers: (name) => classes[name],
  };
}

const TABLES = { ZSD_PRICE_COND: ["MANDT", "KUNNR", "AMOUNT"], ZSD_PRICE_LOG: ["MANDT", "LOG_ID", "KUNNR"] };

const VIP = `CLASS zcl_sd_vip DEFINITION PUBLIC INHERITING FROM zcl_sd_base CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS get_discount REDEFINITION.
    METHODS zif_sd_rule~apply REDEFINITION.
ENDCLASS.

CLASS zcl_sd_vip IMPLEMENTATION.
  METHOD get_discount.
    rv_discount = 0.
  ENDMETHOD.
ENDCLASS.
`;

const report = (sql: string) =>
  `REPORT zr_sd_sql.\n\nDATA lv_kunnr TYPE c LENGTH 10.\n\nSTART-OF-SELECTION.\n${sql}\n`;

describe("structuralIssues: redefinitions", () => {
  it("reports a method redefined without a superclass that defines it", () => {
    const issues = structuralIssues(VIP, lookup({}, { ZCL_SD_BASE: members(["GET_PRICE"]) }));
    expect(issues).toEqual([
      {
        row: 3,
        rows: [3, 3],
        rule: "redefinition",
        message:
          'Method "GET_DISCOUNT" is redefined, but no superclass of ZCL_SD_VIP defines it (superclass ZCL_SD_BASE)',
        subject: "ZCL_SD_VIP~GET_DISCOUNT",
        name: "get_discount",
        code: expect.any(String),
      },
    ]);
  });

  it("accepts a redefinition the superclass defines, and an unknown or open superclass", () => {
    expect(
      structuralIssues(VIP, lookup({}, { ZCL_SD_BASE: members(["GET_PRICE", "GET_DISCOUNT"]) })),
    ).toEqual([]);
    expect(structuralIssues(VIP, lookup({}, {}))).toEqual([]);
    expect(structuralIssues(VIP, lookup({}, { ZCL_SD_BASE: members([], true) }))).toEqual([]);
  });

  it("ignores redefinitions in a class without a superclass", () => {
    const src = VIP.replace(" INHERITING FROM zcl_sd_base", "");
    expect(structuralIssues(src, lookup({}, { ZCL_SD_BASE: members([]) }))).toEqual([]);
  });
});

describe("structuralIssues: SQL columns", () => {
  const issues = (sql: string, tables: Record<string, string[]> = TABLES) =>
    structuralIssues(report(sql), lookup(tables, {})).map((i) => [i.rule, i.row, i.subject, i.message]);

  it("reports a WHERE column missing from the only table", () => {
    expect(
      issues(
        "  SELECT amount FROM zsd_price_cond\n    WHERE campaign_id = @lv_kunnr\n    INTO TABLE @DATA(lt_cond).",
      ),
    ).toEqual([
      ["sql_column", 7, "ZSD_PRICE_COND~CAMPAIGN_ID", 'Column "CAMPAIGN_ID" is not in ZSD_PRICE_COND'],
    ]);
  });

  it("accepts known columns and unknown tables", () => {
    expect(
      issues("  SELECT amount FROM zsd_price_cond WHERE kunnr = @lv_kunnr INTO TABLE @DATA(lt_cond)."),
    ).toEqual([]);
    expect(
      issues("  SELECT amount FROM zsd_other WHERE nothing = @lv_kunnr INTO TABLE @DATA(lt_cond)."),
    ).toEqual([]);
  });

  it("resolves alias qualifiers in a join", () => {
    expect(
      issues(
        "  SELECT c~amount FROM zsd_price_cond AS c\n    INNER JOIN zsd_price_log AS l ON l~kunnr = c~kunnr\n    WHERE l~status = 'X'\n    INTO TABLE @DATA(lt_join).",
      ),
    ).toEqual([["sql_column", 8, "ZSD_PRICE_LOG~STATUS", 'Column "STATUS" is not in ZSD_PRICE_LOG']]);
  });

  it("reports a plain column in a join only when every known source lacks it", () => {
    const join = (col: string) =>
      `  SELECT c~amount FROM zsd_price_cond AS c\n    INNER JOIN zsd_price_log AS l ON l~kunnr = c~kunnr\n    WHERE ${col} = 'X'\n    INTO TABLE @DATA(lt_join).`;
    expect(issues(join("log_id"))).toEqual([]);
    expect(issues(join("status"))).toEqual([
      [
        "sql_column",
        8,
        "ZSD_PRICE_COND, ZSD_PRICE_LOG~STATUS",
        'Column "STATUS" is not in ZSD_PRICE_COND, ZSD_PRICE_LOG',
      ],
    ]);
    expect(issues(join("status"), { ZSD_PRICE_COND: TABLES.ZSD_PRICE_COND })).toEqual([]);
  });

  it("skips select-list aliases and plain columns of statements with subqueries", () => {
    expect(
      issues(
        "  SELECT kunnr, SUM( amount ) AS total FROM zsd_price_cond\n    GROUP BY kunnr\n    ORDER BY total\n    INTO TABLE @DATA(lt_sum).",
      ),
    ).toEqual([]);
    expect(
      issues(
        "  SELECT kunnr FROM zsd_price_cond\n    WHERE kunnr IN ( SELECT kunnr FROM zsd_price_log WHERE status = 'X' )\n    INTO TABLE @DATA(lt_sub).",
      ),
    ).toEqual([]);
  });

  it("checks UPDATE and DELETE columns", () => {
    expect(issues("  UPDATE zsd_price_cond SET discount = 5 WHERE kunnr = @lv_kunnr.")).toEqual([
      ["sql_column", 6, "ZSD_PRICE_COND~DISCOUNT", 'Column "DISCOUNT" is not in ZSD_PRICE_COND'],
    ]);
    expect(issues("  DELETE FROM zsd_price_log WHERE created_on < '20260101'.")).toEqual([
      ["sql_column", 6, "ZSD_PRICE_LOG~CREATED_ON", 'Column "CREATED_ON" is not in ZSD_PRICE_LOG'],
    ]);
  });
});
