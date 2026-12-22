import { expect, it } from "vitest";
import { parseTestCatalog, parseTestReport } from "../src/tests";

it("loads coverage alternatives and rejects invalid or duplicate catalog IDs", () => {
  const row = "- {id: S1, title: Smoke, objects: [PROG:ZCHECK], covers: [a, b]}\n";
  expect(parseTestCatalog(row)[0]?.covers).toEqual(["a", "b"]);
  for (const source of [
    row + row,
    row.replace("PROG:", ""),
    row.replace("covers", "oops"),
    row.replace("[a, b]", "[]"),
  ])
    expect(() => parseTestCatalog(source)).toThrow();
});
it("imports CSV including BOM, quotes and CRLF", () => {
  expect(parseTestReport("csv", '\uFEFFtest,result\r\n"Sales, returns",Passed\r\nB,SKIPPED')).toEqual([
    { test: "Sales, returns", result: "passed" },
    { test: "B", result: "skipped" },
  ]);
});
it("reads nested suites and treats errors, retries and skipped cases conservatively", () => {
  const report =
    '<testsuites><testsuite><testsuite><testcase name="A"/><testcase name="B"><failure/></testcase><testcase name="C"><error/></testcase><testcase name="D" status="notrun"/><testcase name="E"><skipped/></testcase><testcase name="F"><flakyFailure/></testcase></testsuite></testsuite></testsuites>';
  expect(parseTestReport("junit", report).map((r) => r.result)).toEqual([
    "passed",
    "failed",
    "failed",
    "skipped",
    "skipped",
    "failed",
  ]);
});
it.each([
  "bad,result\nA,passed",
  "test,result\nA,good",
  "test,result\nA,failed\nA,passed",
  "test,result\n",
  'test,result\n"A,passed',
])("rejects malformed CSV %s", (text) => {
  expect(() => parseTestReport("csv", text)).toThrow();
});
it.each([
  "<testsuite/>",
  "<testsuite>",
  "<testsuite><testcase/></testsuite>",
  '<!DOCTYPE root><testsuite><testcase name="A"/></testsuite>',
  '<testsuite><testcase name="A" status="pending"/></testsuite>',
  '<testsuite><testcase name="A"/><testcase name="A"><error/></testcase></testsuite>',
])("rejects malformed or ambiguous XML %s", (text) => {
  expect(() => parseTestReport("junit", text)).toThrow();
});
it("caps report sizes and result counts", () => {
  expect(() => parseTestReport("csv", "a".repeat(1048577))).toThrow(/MiB/);
  expect(() => parseTestReport("csv", "test,result\n" + "A,failed\n".repeat(2001))).toThrow(/2000/);
});
