/**
 * The interpreter against Rego's semantics as OPA documents them: rule kinds, iteration, `some`,
 * `every`, `not`, comprehensions, unification, `with`, built-ins, and the errors it reports.
 */
import { describe, expect, it } from "vitest";
import { Program, RegoErrors } from "../src/index";

/** Evaluates `data.t.<rule>` in a module of `rules`. */
function run(rules: string, rule: string, input?: unknown, extra: Record<string, string> = {}) {
  const p = new Program({ "t.rego": `package t\n\n${rules}\n`, ...extra });
  return p.evaluate(`data.t.${rule}`, input).value;
}

function compileErrors(files: Record<string, string>): string[] {
  try {
    new Program(files);
    return [];
  } catch (e) {
    if (e instanceof RegoErrors) return e.errors.map((x) => x.message);
    throw e;
  }
}

describe("rules", () => {
  it("complete rules, defaults and undefined", () => {
    const src = `
default allow := false
allow if input.user == "admin"
level := "high" if input.n > 10
x := 7
`;
    expect(run(src, "allow", { user: "admin" })).toBe(true);
    expect(run(src, "allow", { user: "bob" })).toBe(false);
    expect(run(src, "level", { n: 3 })).toBeUndefined();
    expect(run(src, "level", { n: 30 })).toBe("high");
    expect(run(src, "x")).toBe(7);
    expect(run(src, "nothing")).toBeUndefined();
  });

  it("partial sets and objects, over every definition", () => {
    const src = `
deny contains msg if {
	some item in input.items
	item.size > 2
	msg := sprintf("%s is too big", [item.name])
}

deny contains "no items" if count(input.items) == 0

sizes[item.name] := item.size if {
	some item in input.items
}
`;
    const input = {
      items: [
        { name: "a", size: 1 },
        { name: "b", size: 3 },
        { name: "c", size: 5 },
      ],
    };
    expect(run(src, "deny", input)).toEqual(["b is too big", "c is too big"]);
    expect(run(src, "deny", { items: [] })).toEqual(["no items"]);
    expect(run(src, "sizes", input)).toEqual({ a: 1, b: 3, c: 5 });
    expect(run(src, "deny", { items: [{ name: "a", size: 1 }] })).toEqual([]);
  });

  it("functions, else and default functions", () => {
    const src = `
grade(n) := "a" if n >= 90
else := "b" if n >= 80
else := "c"

double(x) := x * 2

is_admin(u) if u.role == "admin"
is_admin(u) if u.name == "root"

default label(_) := "none"
label(x) := x.label

out := [grade(95), grade(85), grade(10), double(4)]
admins := [u.name | some u in input.users; is_admin(u)]
labels := [label({"label": "x"}), label({})]
`;
    expect(run(src, "out")).toEqual(["a", "b", "c", 8]);
    expect(
      run(src, "admins", {
        users: [{ name: "root", role: "x" }, { name: "kim", role: "admin" }, { name: "lee" }],
      }),
    ).toEqual(["root", "kim"]);
    expect(run(src, "labels")).toEqual(["x", "none"]);
  });

  it("a complete rule with two values is an error, not a guess", () => {
    const src = `
p := 1 if input.a
p := 2 if input.b
`;
    expect(run(src, "p", { a: true })).toBe(1);
    expect(() => run(src, "p", { a: true, b: true })).toThrow(
      /complete rules must not produce multiple outputs/,
    );
  });

  it("a rule's own package and other packages through imports", () => {
    const files = {
      "lib/people.rego": `package lib.people

same(a, b) if upper(a) == upper(b)

admins := {"KIRAN", "LENA"}
`,
      "app.rego": `package app

import data.lib.people

ok if people.same(input.a, "priya")
admin if upper(input.a) in people.admins
via_data if data.lib.people.same(input.a, "PRIYA")
`,
    };
    const p = new Program(files);
    expect(p.evaluate("data.app.ok", { a: "Priya" }).value).toBe(true);
    expect(p.evaluate("data.app.admin", { a: "kiran" }).value).toBe(true);
    expect(p.evaluate("data.app.via_data", { a: "priya" }).value).toBe(true);
    expect(p.evaluate("data.app", { a: "priya" }).value).toEqual({ ok: true, via_data: true });
  });
});

describe("iteration", () => {
  const input = {
    items: [
      { ref: "A", objects: [{ type: "PROG" }, { type: "TABL" }] },
      { ref: "B", objects: [{ type: "CLAS" }] },
    ],
    owners: { A: "priya", B: "omar" },
  };

  it("refs with variables, `_`, `some ... in` over arrays, objects and sets", () => {
    expect(run(`types contains t if t := input.items[_].objects[_].type`, "types", input)).toEqual([
      "CLAS",
      "PROG",
      "TABL",
    ]);
    expect(run(`refs contains [i, x.ref] if { some i; x := input.items[i] }`, "refs", input)).toEqual([
      [0, "A"],
      [1, "B"],
    ]);
    expect(run(`pairs contains [k, v] if some k, v in input.owners`, "pairs", input)).toEqual([
      ["A", "priya"],
      ["B", "omar"],
    ]);
    expect(run(`vals contains v if some v in input.owners`, "vals", input)).toEqual(["omar", "priya"]);
    expect(run(`xs contains x if some x in {3, 1, 2}`, "xs")).toEqual([1, 2, 3]);
    expect(run(`n := count([x | some x in input.items])`, "n", input)).toBe(2);
  });

  it("`every`, true for an empty collection", () => {
    const src = `
all_small if every item in input.items { count(item.objects) < 3 }
all_tables if every item in input.items { some o in item.objects; o.type == "TABL" }
empty if every x in [] { x > 100 }
keys_ok if every k, v in input.owners { startswith(k, upper(substring(v, 0, 0))) }
`;
    expect(run(src, "all_small", input)).toBe(true);
    expect(run(src, "all_tables", input)).toBeUndefined();
    expect(run(src, "empty")).toBe(true);
    expect(run(src, "keys_ok", input)).toBe(true);
  });

  it("`not` and undefined", () => {
    const src = `
no_tabl contains item.ref if {
	some item in input.items
	not has_type(item, "TABL")
}

has_type(item, t) if item.objects[_].type == t

missing if not input.nothing
`;
    expect(run(src, "no_tabl", input)).toEqual(["B"]);
    expect(run(src, "missing", input)).toBe(true);
  });

  it("comprehensions: arrays keep the set's order, objects reject two values for a key", () => {
    expect(run(`xs := [x | some x in {"b", "a", "c"}]`, "xs")).toEqual(["a", "b", "c"]);
    expect(run(`o := {k: count(v) | some k, v in {"x": [1, 2], "y": []}}`, "o")).toEqual({ x: 2, y: 0 });
    expect(run(`s := {x % 3 | some x in numbers.range(1, 9)}`, "s")).toEqual([0, 1, 2]);
    expect(() => run(`o := {"k": x | some x in [1, 2]}`, "o")).toThrow(/two values for key "k"/);
  });
});

describe("expressions", () => {
  it("precedence: arithmetic over comparison, set operators over ==, `in` loosest", () => {
    expect(run(`p := 1 + 2 * 3`, "p")).toBe(7);
    expect(run(`p if 1 + 2 * 3 == 7`, "p")).toBe(true);
    expect(run(`p := {1, 2} | {3} == {1, 2, 3}`, "p")).toBe(true);
    expect(run(`p := {1, 2, 3} & {2, 3, 4}`, "p")).toEqual([2, 3]);
    expect(run(`p := {1, 2, 3} - {2}`, "p")).toEqual([1, 3]);
    expect(run(`p := 1 + 1 in [2, 3]`, "p")).toBe(true);
    expect(run(`p := -2 * 3`, "p")).toBe(-6);
    expect(run(`p := 7 / 2`, "p")).toBe(3.5);
    expect(run(`p := 7 % 3`, "p")).toBe(1);
  });

  it("equality is structural: numbers, objects and sets", () => {
    expect(run(`p if 1 == 1.0`, "p")).toBe(true);
    expect(run(`p if ({"a": [1, {"b": 2}]} == {"a": [1, {"b": 2}]})`, "p")).toBe(true);
    expect(run(`p if ({[1], [2]} == {[2], [1]})`, "p")).toBe(true);
    expect(run(`p if ({"a": 1} != {"a": 2})`, "p")).toBe(true);
    expect(run(`p if [1, 2] < [1, 3]`, "p")).toBe(true);
    expect(run(`p if null < false`, "p")).toBe(true);
  });

  it("unification and destructuring", () => {
    expect(run(`p := x if { [x, 2] = [1, 2] }`, "p")).toBe(1);
    expect(run(`p := [a, b] if { [a, b] := split("x:y", ":") }`, "p")).toEqual(["x", "y"]);
    expect(run(`p := v if { {"k": v} := {"k": 9} }`, "p")).toBe(9);
    expect(run(`p := y if { x := 3; y = x }`, "p")).toBe(3);
    expect(run(`p if { [1, x] = [2, 3] }`, "p")).toBeUndefined();
    expect(run(`p := count(input.xs) if input.xs = [_, _]`, "p", { xs: [5, 6] })).toBe(2);
  });

  it("`with` replaces input, data and rules for one expression", () => {
    const src = `
level := l if l := data.config.level
mode := input.mode
uses_mode := m if m := mode with input as {"mode": "test"}
uses_level := l if l := level with data.config.level as "high"
deep := d if d := mode with input.mode as "deep"
inner := x if x := level with level as "mocked"
`;
    const files = { "config/data.json": JSON.stringify({ level: "low", other: 1 }) };
    expect(run(src, "level", undefined, files)).toBe("low");
    expect(run(src, "uses_mode", { mode: "real" }, files)).toBe("test");
    expect(run(src, "uses_level", undefined, files)).toBe("high");
    expect(run(src, "deep", { mode: "x", y: 1 }, files)).toBe("deep");
    expect(run(src, "inner", undefined, files)).toBe("mocked");
    expect(run(src, "mode", { mode: "real" }, files)).toBe("real");
  });
});

describe("built-ins", () => {
  const value = (expr: string, input?: unknown) => run(`v := ${expr}`, "v", input);

  it("strings and sprintf", () => {
    expect(value(`sprintf("%s has %d objects (%v) %q", ["K4DK900231", 2, ["a", 1], "x"])`)).toBe(
      'K4DK900231 has 2 objects (["a", 1]) "x"',
    );
    expect(value(`sprintf("%v %v %v", [{"a": 1}, {1, 2}, set()])`)).toBe('{"a": 1} {1, 2} set()');
    expect(value(`sprintf("%.2f|%5s|%-3d|%03d", [3.14159, "ab", 7, 5])`)).toBe("3.14|   ab|7  |005");
    expect(value(`sprintf("%s", [])`)).toBe("%!s(MISSING)");
    expect(value(`concat(", ", {"b", "a"})`)).toBe("a, b");
    expect(
      value(`[startswith("ZKST_X", "ZKST"), endswith("a.rego", ".rego"), contains("abc", "b")]`),
    ).toEqual([true, true, true]);
    expect(
      value(`[upper("sd-1"), lower("AB"), trim_space("  x "), trim("--x--", "-"), replace("a.b", ".", "/")]`),
    ).toEqual(["SD-1", "ab", "x", "x", "a/b"]);
    expect(value(`[count("héllo"), indexof("héllo", "l"), substring("héllo", 1, 3)]`)).toEqual([5, 2, "éll"]);
    expect(value(`format_int(255, 16)`)).toBe("ff");
  });

  it("regex.match (RE2 flags) and glob.match (delimiters)", () => {
    expect(value(`regex.match("^[A-Z]+-[0-9]+$", "SD-1057")`)).toBe(true);
    expect(value(`regex.match("^[A-Z]+-[0-9]+$", "sd-1057")`)).toBe(false);
    expect(value(`regex.match("(?i)^sd-", "SD-9")`)).toBe(true);
    expect(value(`glob.match("ZKST_TEMPLATE*", [], "ZKST_TEMPLATE_SD")`)).toBe(true);
    expect(value(`glob.match("*.example.com", [], "a.b.example.com")`)).toBe(false);
    expect(value(`glob.match("**.example.com", [], "a.b.example.com")`)).toBe(true);
    expect(value(`glob.match("*.example.com", null, "a.b.example.com")`)).toBe(true);
    expect(value(`glob.match("PROG:ZR_{SD,FI}_*", [], "PROG:ZR_FI_X")`)).toBe(true);
    expect(value(`glob.match("[!a]?", [], "bc")`)).toBe(true);
  });

  it("objects, arrays, sets and numbers", () => {
    expect(value(`object.get({"a": {"b": 1}}, ["a", "b"], 0)`)).toBe(1);
    expect(value(`object.get({"a": {"b": 1}}, ["a", "c"], 0)`)).toBe(0);
    expect(value(`object.get({"a": 1}, "z", "d")`)).toBe("d");
    expect(value(`object.get({"a": [{"b": 1}]}, ["a", 0, "b"], 0)`)).toBe(1);
    expect(value(`object.get({"a": null}, ["a", "b"], "d")`)).toBe("d");
    expect(value(`object.get({"a": 1}, [], "d")`)).toBe("d");
    expect(value(`object.union({"a": 1, "c": {"d": 3}}, {"a": 7, "c": {"e": 5}})`)).toEqual({
      a: 7,
      c: { d: 3, e: 5 },
    });
    expect(value(`object.remove({"a": 1, "b": 2}, ["a"])`)).toEqual({ b: 2 });
    expect(value(`object.keys({"a": 1, "b": 2})`)).toEqual(["a", "b"]);
    expect(value(`array.concat([1], [2, 3])`)).toEqual([1, 2, 3]);
    expect(value(`array.slice([1, 2, 3, 4], 1, 10)`)).toEqual([2, 3, 4]);
    expect(value(`union({{1}, {2, 3}})`)).toEqual([1, 2, 3]);
    expect(value(`intersection({{1, 2}, {2, 3}})`)).toEqual([2]);
    expect(value(`[count([1, 2]), sum([1, 2.5]), max([3, 9, 1]), min({4, 2}), sort([3, 1, 2])]`)).toEqual([
      2,
      3.5,
      9,
      2,
      [1, 2, 3],
    ]);
    expect(
      value(`[abs(-2), round(2.5), round(-2.5), ceil(1.2), floor(1.8), to_number("42"), to_number(true)]`),
    ).toEqual([2, 3, -3, 2, 1, 42, 1]);
    expect(value(`[is_string("x"), is_number("x"), type_name({}), type_name(set())]`)).toEqual([
      true,
      false,
      "object",
      "set",
    ]);
    expect(value(`max([])`)).toBeUndefined();
  });

  it("time and JSON", () => {
    expect(value(`time.parse_rfc3339_ns("1970-01-01T00:00:01.5Z")`)).toBe(1_500_000_000);
    expect(
      value(
        `time.parse_rfc3339_ns("2026-12-15T10:00:00+01:00") == time.parse_rfc3339_ns("2026-12-15T09:00:00Z")`,
      ),
    ).toBe(true);
    expect(value(`time.weekday(time.parse_rfc3339_ns("2026-12-18T12:00:00Z"))`)).toBe("Friday");
    expect(value(`time.clock(time.parse_rfc3339_ns("2026-12-18T02:30:05Z"))`)).toEqual([2, 30, 5]);
    expect(value(`time.date(time.parse_rfc3339_ns("2026-12-18T02:30:05Z"))`)).toEqual([2026, 12, 18]);
    expect(value(`json.marshal({"b": [1, {"x"}], "a": null})`)).toBe('{"a":null,"b":[1,["x"]]}');
    expect(value(`json.unmarshal("{\\"a\\": [1]}")`)).toEqual({ a: [1] });
    expect(() => value(`time.parse_rfc3339_ns("2026-13-01T00:00:00Z")`)).toThrow(/isn't a valid time/);
  });

  it("a wrong operand type stops the evaluation (fail closed)", () => {
    expect(() => value(`count(5)`)).toThrow(
      /t\.rego:3:\d+: count: operand 1 must be a string, an array, an object or a set but got number/,
    );
    expect(() => value(`"a" + 1`)).toThrow(/plus: operand 1 must be a number/);
    expect(() => value(`1 / 0`)).toThrow(/divide by zero/);
  });
});

describe("errors", () => {
  it("parse errors name the file, line and column", () => {
    expect(compileErrors({ "a.rego": "package a\n\np if {\n  x := 1\n  y := \n}\n" })).toEqual([
      expect.stringMatching(/^a\.rego:6:1: unexpected `}`/),
    ]);
    expect(compileErrors({ "b.rego": "package b\n\np {\n  true\n}\n" })).toEqual([
      "b.rego:3:3: Rego v1 writes `if` before a rule's body",
    ]);
    expect(compileErrors({ "c.rego": "package c\n\ndeny[msg] if { msg := 1 }\n" })[0]).toMatch(/contains/);
  });

  it("compile errors: unsafe and reassigned variables, unknown functions, arity, conflicting rule kinds", () => {
    const errs = compileErrors({
      "a.rego": `package a

p if { x > 1 }
q if { y := 1; y := 2 }
r if { nope(1) }
s if { count(1, 2) }
t := 1
t contains 2 if true
`,
    });
    expect(errs).toEqual([
      expect.stringMatching(/a\.rego:8:1: rule t is defined as a set rule and as a complete rule/),
      expect.stringMatching(/a\.rego:3:8: var x is unsafe/),
      expect.stringMatching(/a\.rego:4:16: var y is assigned above/),
      expect.stringMatching(/a\.rego:5:8: undefined function nope/),
      expect.stringMatching(/a\.rego:6:8: count takes 1 argument, not 2/),
    ]);
  });

  it("a rule that depends on itself is an error", () => {
    expect(() => run(`p if q\nq if p`, "p")).toThrow(/depends on itself/);
  });

  it("a runaway evaluation stops at its step budget", () => {
    const p = new Program({
      "t.rego":
        "package t\n\nn := count([x | some x in numbers.range(1, 100000); some y in numbers.range(1, 100)])\n",
    });
    expect(() => p.evaluate("data.t.n", undefined, { budget: 100_000 })).toThrow(/too many steps/);
  });
});

describe("tests", () => {
  it("runs test_ rules: true passes, false, undefined and errors fail, todo_ is skipped", () => {
    const p = new Program({
      "t_test.rego": `package t_test

test_pass if 1 == 1
test_false := false
test_undefined if input.x
test_error if count(1) == 1
todo_test_later if false
test_with if {
	print("checking", input.n)
	input.n == 2 with input as {"n": 2}
}
`,
    });
    const results = Object.fromEntries(p.test().map((r) => [r.name, r]));
    expect(results.test_pass?.pass).toBe(true);
    expect(results.test_false?.pass).toBe(false);
    expect(results.test_undefined?.pass).toBe(false);
    expect(results.test_error).toMatchObject({
      pass: false,
      error: expect.stringMatching(/count: operand 1/),
    });
    expect(results.todo_test_later?.skipped).toBe(true);
    expect(results.test_with).toMatchObject({ pass: true, prints: ["checking <undefined>"] });
  });
});
