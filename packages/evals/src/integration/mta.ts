import { diffMta } from "@triage/core";
import { parseMta } from "@triage/ingest";
import {
  type CaseKind,
  type CaseResult,
  type Expected,
  I_PER_OPERATOR,
  placeMatches,
  sample,
  splice,
  worst,
} from "./cases";
import type { CapSource } from "./sources";

/**
 * MTA mutations: edits to the real `mta.yaml` (CAP sflight), read again by the descriptor parser and
 * diffed against the original as the deployed version. Labels come from reading the YAML's lines:
 * which names a `requires` list holds, which a module `provides`. Every mutation but two raises the
 * version, as a real new version would: the two that don't test the version rules themselves.
 */

interface Line {
  start: number;
  end: number;
  indent: number;
  content: string;
}

interface Item {
  name: string;
  start: number;
  /** Exclusive. */
  end: number;
}

interface Candidate {
  op: string;
  kind: CaseKind;
  site: string;
  expected: Expected;
  text: () => string;
}

function linesOf(text: string): Line[] {
  const out: Line[] = [];
  for (let start = 0; start < text.length; ) {
    const nl = text.indexOf("\n", start);
    const end = nl < 0 ? text.length : nl + 1;
    const raw = text.slice(start, end).replace(/\r?\n$/, "");
    out.push({ start, end, indent: raw.length - raw.trimStart().length, content: raw.trim() });
    start = end;
  }
  return out;
}

/** A scalar without a trailing `# comment` and without its quotes. */
const unquote = (s: string) =>
  s
    .replace(/\s+#.*$/, "")
    .trim()
    .replace(/^(['"])(.*)\1$/, "$2");

/** The `- name:` items of the list under the key at line `key`, up to line `limit`. */
function listUnder(ls: Line[], key: number, limit: number): Item[] {
  const keyIndent = (ls[key] as Line).indent;
  const out: Item[] = [];
  let listIndent = -1;
  let i = key + 1;
  for (; i < limit; i++) {
    const l = ls[i] as Line;
    if (l.content === "" || l.content.startsWith("#")) continue;
    if (l.indent < keyIndent || (l.indent === keyIndent && !l.content.startsWith("- "))) break;
    if (listIndent < 0 && l.content.startsWith("- ")) listIndent = l.indent;
    if (l.indent === listIndent && l.content.startsWith("- ")) {
      const last = out[out.length - 1];
      if (last) last.end = i;
      out.push({ name: unquote(/^-\s+name:\s*(.+?)\s*$/.exec(l.content)?.[1] ?? ""), start: i, end: -1 });
    } else if (listIndent >= 0 && l.indent < listIndent) break;
  }
  const last = out[out.length - 1];
  if (last) last.end = i;
  return out;
}

/** The line of `key:` directly under an item (or the document, for `item` undefined). */
function keyLine(ls: Line[], key: string, item?: Item): number | undefined {
  const from = item ? item.start : 0;
  const to = item ? item.end : ls.length;
  const indent = item ? (ls[item.start] as Line).indent + 2 : 0;
  for (let i = from; i < to; i++) {
    const l = ls[i] as Line;
    if (i === item?.start) continue;
    if (l.indent === indent && (l.content === `${key}:` || l.content.startsWith(`${key}:`))) return i;
  }
  return undefined;
}

function nestedKey(ls: Line[], parent: number, key: string, limit: number): number | undefined {
  const indent = (ls[parent] as Line).indent;
  for (let i = parent + 1; i < limit; i++) {
    const l = ls[i] as Line;
    if (l.content === "" || l.content.startsWith("#")) continue;
    if (l.indent <= indent) return undefined;
    if (l.indent === indent + 2 && l.content.startsWith(`${key}:`)) return i;
  }
  return undefined;
}

const scalarOf = (l: Line) => unquote(l.content.slice(l.content.indexOf(":") + 1).trim());

function mtaCandidates(text: string): Candidate[] {
  const ls = linesOf(text);
  const out: Candidate[] = [];
  const cut = (from: number, to: number, insert = "") =>
    splice(text, (ls[from] as Line).start, to < ls.length ? (ls[to] as Line).start : text.length, insert);
  const versionLine = keyLine(ls, "version");
  const version = versionLine === undefined ? undefined : scalarOf(ls[versionLine] as Line);
  const parts = version?.split(".").map(Number) ?? [];
  const bumped = parts.length === 3 ? `${parts[0]}.${parts[1]}.${(parts[2] as number) + 1}` : undefined;
  const bump = (t: string) => (version && bumped ? t.replace(/^version:\s*\S+/m, `version: ${bumped}`) : t);
  const add = (op: string, kind: CaseKind, site: string, expected: Expected, f: () => string) =>
    out.push({ op: `mta.${op}`, kind, site, expected, text: f });
  const pass: Expected = { decision: "PASS", rules: [] };

  const modulesKey = keyLine(ls, "modules");
  const resourcesKey = keyLine(ls, "resources");
  const modules = modulesKey === undefined ? [] : listUnder(ls, modulesKey, ls.length);
  const resources = resourcesKey === undefined ? [] : listUnder(ls, resourcesKey, ls.length);
  const owners = [
    ...modules.map((m) => ({ item: m, path: `modules/${m.name}` })),
    ...resources.map((r) => ({ item: r, path: `resources/${r.name}` })),
  ];
  const requires = owners.flatMap((o) => {
    const k = keyLine(ls, "requires", o.item);
    return k === undefined ? [] : listUnder(ls, k, o.item.end).map((r) => ({ owner: o, req: r }));
  });
  const provides = modules.flatMap((m) => {
    const k = keyLine(ls, "provides", m);
    return k === undefined ? [] : listUnder(ls, k, m.end).map((p) => ({ module: m, name: p.name }));
  });
  const requirerOf = (name: string) => requires.find((r) => r.req.name === name);

  if (version && parts.length === 3 && (parts[0] as number) >= 1)
    add(
      "lower_version",
      "breaking",
      `version ${version}`,
      { decision: "BLOCK", rules: ["version_lower"], ref: "version" },
      () => text.replace(/^version:\s*\S+/m, `version: ${(parts[0] as number) - 1}.9.0`),
    );
  add("bump_version", "harmless", `version ${version}`, pass, () => bump(text));
  add("comment", "harmless", "top", pass, () => bump(`# reviewed by the release gate\n${text}`));

  for (const r of resources) {
    const params = keyLine(ls, "parameters", r);
    const service = params === undefined ? undefined : nestedKey(ls, params, "service", r.end);
    const plan = params === undefined ? undefined : nestedKey(ls, params, "service-plan", r.end);
    const line = (i: number, v: string) => () => {
      const l = ls[i] as Line;
      const key = l.content.slice(0, l.content.indexOf(":"));
      return bump(cut(i, i + 1, `${" ".repeat(l.indent)}${key}: ${v}\n`));
    };
    if (service !== undefined) {
      const s = scalarOf(ls[service] as Line);
      add(
        "change_service",
        "breaking",
        `${r.name} ${s}`,
        { decision: "BLOCK", rules: ["service_changed"], ref: `resources/${r.name}/service` },
        line(service, s === "destination" ? "xsuaa" : "destination"),
      );
    }
    if (plan !== undefined) {
      const p = scalarOf(ls[plan] as Line);
      add(
        "change_plan",
        "risky",
        `${r.name} ${p}`,
        { decision: "WARN", rules: ["service_plan_changed"], ref: `resources/${r.name}/service-plan` },
        line(plan, `${p}-ha`),
      );
    }
    const requirer = requirerOf(r.name);
    add(
      "rename_resource",
      requirer ? "breaking" : "risky",
      r.name,
      requirer
        ? {
            decision: "BLOCK",
            rules: ["requirement_unresolved"],
            ref: `${requirer.owner.path}/requires/${r.name}`,
          }
        : { decision: "WARN", rules: ["resource_removed"], ref: `resources/${r.name}` },
      () => {
        const l = ls[r.start] as Line;
        return bump(cut(r.start, r.start + 1, `${" ".repeat(l.indent)}- name: ${r.name}-v2\n`));
      },
    );
    // The resource and every binding to it.
    add(
      "remove_resource",
      "risky",
      r.name,
      { decision: "WARN", rules: ["resource_removed"], ref: `resources/${r.name}` },
      () => {
        const spans = [r, ...requires.filter((x) => x.req.name === r.name).map((x) => x.req)].sort(
          (a, b) => b.start - a.start,
        );
        let t = text;
        for (const s of spans)
          t = splice(
            t,
            (ls[s.start] as Line).start,
            s.end < ls.length ? (ls[s.end] as Line).start : t.length,
          );
        return bump(t);
      },
    );
    const rc = (() => {
      for (let i = r.start; i < r.end; i++) if ((ls[i] as Line).content === "role-collections:") return i;
      return undefined;
    })();
    if (rc !== undefined) {
      const collections = listUnder(ls, rc, r.end);
      for (const c of collections)
        add(
          "remove_role_collection",
          "risky",
          `${r.name} ${c.name}`,
          {
            decision: "WARN",
            rules: ["role_collection_removed"],
            ref: `resources/${r.name}/role-collections/${c.name}`,
          },
          () => bump(cut(c.start, c.end)),
        );
      const last = collections[collections.length - 1];
      if (last) {
        const indent = " ".repeat((ls[last.start] as Line).indent);
        add("add_role_collection", "harmless", r.name, pass, () =>
          bump(
            cut(
              last.end,
              last.end,
              `${indent}- name: 'sflight-auditor-\${space}'\n${indent}  description: Audit travels\n${indent}  role-template-references:\n${indent}    - $XSAPPNAME.reviewer\n`,
            ),
          ),
        );
      }
    }
  }

  for (const { owner, req } of requires) {
    const l = ls[req.start] as Line;
    add(
      "break_requirement",
      "breaking",
      `${owner.path} requires ${req.name}`,
      {
        decision: "BLOCK",
        rules: ["requirement_unresolved"],
        ref: `${owner.path}/requires/${req.name}-missing`,
      },
      () => bump(cut(req.start, req.start + 1, `${" ".repeat(l.indent)}- name: ${req.name}-missing\n`)),
    );
  }

  for (const m of modules) {
    const provided = provides.filter((p) => p.module === m).map((p) => p.name);
    const needed = provided.map(requirerOf).find((x) => x !== undefined);
    add(
      "remove_module",
      needed ? "breaking" : "risky",
      m.name,
      needed
        ? {
            decision: "BLOCK",
            rules: ["requirement_unresolved"],
            ref: `${needed.owner.path}/requires/${needed.req.name}`,
          }
        : { decision: "WARN", rules: ["module_removed"], ref: `modules/${m.name}` },
      () => bump(cut(m.start, m.end)),
    );
    const path = keyLine(ls, "path", m);
    if (path !== undefined) {
      const l = ls[path] as Line;
      add(
        "same_version_new_content",
        "risky",
        `${m.name} path`,
        { decision: "WARN", rules: ["version_same"], ref: "version" },
        () => cut(path, path + 1, `${" ".repeat(l.indent)}path: ${scalarOf(l)}-v2\n`),
      );
    }
    const req = keyLine(ls, "requires", m);
    if (req !== undefined) {
      const list = listUnder(ls, req, m.end);
      const free = resources.find((r) => !list.some((x) => x.name === r.name));
      const first = list[0];
      if (free && first) {
        const indent = " ".repeat((ls[first.start] as Line).indent);
        add("add_binding", "harmless", `${m.name} + ${free.name}`, pass, () =>
          bump(cut(first.start, first.start, `${indent}- name: ${free.name}\n`)),
        );
      }
    }
  }
  const lastModule = modules[modules.length - 1];
  if (lastModule) {
    const indent = " ".repeat((ls[lastModule.start] as Line).indent);
    add("add_module", "harmless", "modules", pass, () =>
      bump(
        cut(
          lastModule.end,
          lastModule.end,
          `${indent}- name: triage-notes-app\n${indent}  type: html5\n${indent}  path: app/triage_notes\n${indent}  build-parameters:\n${indent}    build-result: dist\n${indent}    builder: custom\n${indent}    commands:\n${indent}      - npm run build\n${indent}    supported-platforms: []\n\n`,
        ),
      ),
    );
  }
  const lastResource = resources[resources.length - 1];
  if (lastResource) {
    const indent = " ".repeat((ls[lastResource.start] as Line).indent);
    add("add_resource", "harmless", "resources", pass, () =>
      bump(
        `${text.replace(/\s*$/, "\n")}\n${indent}- name: sflight-application-logs\n${indent}  type: org.cloudfoundry.managed-service\n${indent}  parameters:\n${indent}    service: application-logs\n${indent}    service-plan: lite\n`,
      ),
    );
  }
  ls.forEach((l, i) => {
    if (/^ignore:\s*\[/.test(l.content))
      add("build_ignore", "harmless", `line ${i + 1}`, pass, () =>
        bump(cut(i, i + 1, `${" ".repeat(l.indent)}${l.content.replace(/\]\s*$/, ', "test/"]')}\n`)),
      );
  });
  return out;
}

export function runMtaCases(cap: readonly CapSource[], per = I_PER_OPERATOR): CaseResult[] {
  const out: CaseResult[] = [];
  for (const s of cap)
    for (const [path, text] of s.files) {
      if (!/(^|\/)mta\.yaml$/.test(path)) continue;
      const before = parseMta(text);
      const byOp = new Map<string, Candidate[]>();
      for (const c of mtaCandidates(text)) byOp.set(c.op, [...(byOp.get(c.op) ?? []), c]);
      for (const [op, list] of [...byOp].sort(([a], [b]) => a.localeCompare(b)))
        for (const c of sample(list, per, `${op}|${s.source}/${path}`)) {
          const base = {
            id: "",
            family: "mta" as const,
            op,
            kind: c.kind,
            source: `${s.source}/${path}`,
            site: c.site,
            expected: c.expected,
          };
          try {
            const changes = diffMta(before, parseMta(c.text()));
            const decision = worst(changes.map((x) => x.severity));
            const exact =
              c.kind === "harmless"
                ? decision === "PASS"
                : changes.some(
                    (x) => c.expected.rules.includes(x.rule) && placeMatches(x.path, c.expected.ref),
                  );
            out.push({
              ...base,
              decision,
              correct: decision === c.expected.decision,
              exact,
              found: changes.slice(0, 4).map((x) => `${x.rule}@${x.path}`),
            });
          } catch (e) {
            out.push({
              ...base,
              decision: "ERROR",
              correct: false,
              exact: false,
              found: [],
              error: (e as Error).message,
            });
          }
        }
    }
  return out;
}
