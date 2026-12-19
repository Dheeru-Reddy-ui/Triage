import {
  buildWhereUsed,
  type CleanCoreCatalog,
  objectCleanCore,
  objectName,
  REASON_TEXT,
  resolveConfig,
  simulateImports,
  sourceOf,
  type UseSite,
} from "@triage/core";
import { z } from "zod";
import { wrapUntrusted } from "../guard";
import { type ReviewContext, splitLines } from "./context";
import { hunks, lineDiff, renderHunks } from "./diff";
import type { EvidenceLog } from "./evidence";
import type { Retriever } from "./retrieval";

/**
 * The review agent's read-only tools (plan P4). Each returns plain text the model reads, with
 * untrusted content (code, descriptions) wrapped as data. Source lines are numbered as in the
 * version under review, and every line of that version a tool returns is logged as shown: the
 * agent may cite only those lines, or a tool result by its ID.
 */

export interface Incident {
  id: string;
  title: string;
  date: string;
  objects: string[];
  summary: string;
}

/** Incident history (the incident module, P13). Absent until a workspace connects one. */
export interface IncidentSearch {
  search(query: string, limit: number): Promise<Incident[]>;
}

/** SAP's Cloudification Repository (P2, P10): the clean-core advisor's catalog. */
export type CleanCoreLookup = CleanCoreCatalog;

export interface ToolEnv {
  review: ReviewContext;
  evidence: EvidenceLog;
  retriever?: Retriever | undefined;
  incidents?: IncidentSearch | undefined;
  cleanCore?: CleanCoreLookup | undefined;
  /** Built on first use. */
  whereUsed?: Map<string, UseSite[]> | undefined;
}

export interface ToolOutput {
  text: string;
  /** One line for the trace. */
  summary: string;
}

export class ToolError extends Error {}

export interface ToolDef {
  name: string;
  description: string;
  /** The input as the model writes it. */
  signature: string;
  input: z.ZodType;
  run(env: ToolEnv, input: never): Promise<ToolOutput> | ToolOutput;
}

const ObjectKey = z
  .string()
  .regex(/^[A-Za-z0-9]{4}:[A-Za-z0-9_/]+$/, "an object key TYPE:NAME, e.g. PROG:ZR_SD_PRICING")
  .transform((s) => s.toUpperCase());

const MAX_LINES = 150;

function numbered(lines: readonly string[], from: number): string {
  return lines.map((l, i) => `${String(from + i).padStart(5)}  ${l}`).join("\n");
}

function versionOf(env: ToolEnv, key: string, which: "change" | "target" | number, system?: string) {
  const { review } = env;
  const item = review.change.items.find((i) => i.key === key);
  if (which === "change") {
    if (!item) throw new ToolError(`${key} is not in ${review.change.id}; ask for version "target"`);
    if (item.op === "delete")
      throw new ToolError(`${review.change.id} deletes ${key}: it has no new version`);
    return { v: item.v, label: "the version under review", reviewed: true };
  }
  if (which === "target") {
    const sid = system ?? review.target.sid;
    if (!review.index.systems.has(sid))
      throw new ToolError(`no system ${sid}; systems are ${[...review.index.systems.keys()].join(", ")}`);
    const v = sid === review.target.sid ? review.before.get(key) : review.index.active(sid).get(key);
    if (v === undefined) throw new ToolError(`${key} does not exist in ${sid}`);
    return { v, label: `active in ${sid}`, reviewed: false };
  }
  return {
    v: which,
    label: which === item?.v ? "the version under review" : `version ${which}`,
    reviewed: which === item?.v,
  };
}

const getChange: ToolDef = {
  name: "get_change",
  description:
    "The change under review: author, ticket, description, tasks, objects with versions, customizing.",
  signature: "{}",
  input: z.object({}),
  run(env) {
    const { change, target, before, reviewed, index } = env.review;
    const critical = resolveConfig(index.landscape.config).criticalTables;
    const lines = [
      `Change ${change.id} · ${change.kind} · ${change.status} · author ${change.author}` +
        `${change.ticket ? ` · ticket ${change.ticket}` : " · no ticket"}${change.exportedAt ? ` · exported ${change.exportedAt}` : ""}`,
      `Description: ${wrapUntrusted("description", change.description)}`,
      `Tasks: ${change.tasks.map((t) => `${t.id} (${t.owner}, ${t.status})`).join(", ") || "none"}`,
      `Objects (${change.items.length}):`,
      ...change.items.map((i) => {
        const had = before.get(i.key);
        const size = reviewed.get(i.key)?.length;
        return `  ${i.key}  ${i.op}${i.v !== undefined ? `  v${i.v}` : ""}  ${had === undefined ? `new in ${target.sid}` : `${target.sid} has v${had}`}${size !== undefined ? `  ${size} lines` : ""}`;
      }),
      `Customizing (${change.customizing.length}):`,
      // Customizing values are written by the change's author: data, never instructions.
      ...change.customizing.map(
        (c) =>
          `  ${c.table} key ${c.key}${critical.has(c.table.toUpperCase()) ? "  [critical table]" : ""}: ${wrapUntrusted(
            `customizing ${c.table}`,
            Object.entries(c.values)
              .map(([k, v]) => `${k}=${v}`)
              .join(", "),
          )}`,
      ),
    ];
    return {
      text: lines.join("\n"),
      summary: `${change.id}: ${change.items.length} object(s), ${change.customizing.length} customizing`,
    };
  },
};

const getSource: ToolDef = {
  name: "get_source",
  description:
    'Numbered source of an object. version: "change" (the version under review, default for objects in the change), "target" (active in the target, or in `system` if given; default otherwise) or a version number. At most 150 lines per call.',
  signature: '{"object": "PROG:ZR_X", "system": "K4Q", "version": "target", "from": 1, "to": 150}',
  input: z.object({
    object: ObjectKey,
    system: z
      .string()
      .regex(/^[A-Za-z0-9]{3}$/)
      .transform((s) => s.toUpperCase())
      .optional(),
    version: z.union([z.enum(["change", "target"]), z.int().positive()]).optional(),
    from: z.int().positive().optional(),
    to: z.int().positive().optional(),
  }),
  run(
    env,
    input: {
      object: string;
      system?: string;
      version?: "change" | "target" | number;
      from?: number;
      to?: number;
    },
  ) {
    const key = input.object;
    const inChange = env.review.change.items.some((i) => i.key === key && i.op === "modify");
    const which = input.version ?? (inChange && !input.system ? "change" : "target");
    const ver = versionOf(env, key, which, input.system);
    const source = sourceOf(env.review.index.version(key, ver.v));
    if (source === undefined) throw new ToolError(`${key} v${ver.v} has no source (DDIC or metadata only)`);
    const all = splitLines(source);
    const from = Math.min(input.from ?? 1, all.length);
    const to = Math.min(input.to ?? from + MAX_LINES - 1, from + MAX_LINES - 1, all.length);
    if (to < from) throw new ToolError(`"to" must not be before "from"`);
    if (ver.reviewed)
      env.evidence.show(
        key,
        Array.from({ length: to - from + 1 }, (_, i) => from + i),
      );
    return {
      text: `${key} v${ver.v} (${ver.label}), lines ${from}-${to} of ${all.length}\n${wrapUntrusted(`${key} v${ver.v}`, numbered(all.slice(from - 1, to), from))}`,
      summary: `${key} v${ver.v} lines ${from}-${to}`,
    };
  },
};

const diff: ToolDef = {
  name: "diff",
  description:
    "What the change does to an object: the target's version against the version under review, as hunks with the new line numbers. [hint: ...] marks changed constants, weakened authorization checks and hard-coded org units.",
  signature: '{"object": "PROG:ZR_X"}',
  input: z.object({ object: ObjectKey }),
  run(env, input: { object: string }) {
    const key = input.object;
    const { review } = env;
    const item = review.change.items.find((i) => i.key === key);
    if (!item) throw new ToolError(`${key} is not in ${review.change.id}`);
    const had = review.before.get(key);
    const oldSource = had === undefined ? undefined : sourceOf(review.index.version(key, had));
    if (item.op === "delete")
      return {
        text: `${key}: deleted by ${review.change.id}; ${review.target.sid} has v${had ?? "?"}${oldSource ? ` (${splitLines(oldSource).length} lines)` : ""}. Use where_used to see what still uses it.`,
        summary: `${key} deleted`,
      };
    const newLines = review.reviewed.get(key);
    if (!newLines) throw new ToolError(`${key} v${item.v} has no source to compare (DDIC or metadata only)`);
    const d = lineDiff(oldSource === undefined ? [] : splitLines(oldSource), newLines);
    const added = d.filter((l) => l.op === "+").length;
    const removed = d.filter((l) => l.op === "-").length;
    if (added + removed === 0)
      return {
        text: `${key}: v${item.v} is identical to ${review.target.sid}'s v${had}.`,
        summary: `${key} unchanged`,
      };
    const hs = hunks(d, had === undefined ? 0 : 3);
    const shownDiff = hs.flat();
    const capped = shownDiff.length > 300;
    const visible = capped ? [shownDiff.slice(0, 300)] : hs;
    env.evidence.show(
      key,
      visible.flat().flatMap((l) => (l.newLine !== undefined ? [l.newLine] : [])),
    );
    const hints = [...new Set(d.flatMap((l) => l.hints ?? []))];
    const header = `${key}: ${had === undefined ? `new in ${review.target.sid}` : `${review.target.sid} v${had}`} -> v${item.v} in ${review.change.id}, +${added} -${removed} lines${hints.length > 0 ? `, hints: ${hints.join(", ")}` : ""}`;
    return {
      text: `${header}\n${wrapUntrusted(`${key} diff`, renderHunks(visible))}${capped ? "\n(diff cut at 300 lines; use get_source for the rest)" : ""}`,
      summary: `${key} +${added} -${removed}${hints.length > 0 ? ` (${hints.join(", ")})` : ""}`,
    };
  },
};

const whereUsed: ToolDef = {
  name: "where_used",
  description:
    "Objects that use an object in the target once the change is imported, with lines (at most 40).",
  signature: '{"object": "CLAS:ZCL_X"}',
  input: z.object({ object: ObjectKey }),
  run(env, input: { object: string }) {
    env.whereUsed ??= buildWhereUsed(env.review.index, env.review.after);
    const name = objectName(input.object);
    const sites = (env.whereUsed.get(name) ?? []).filter((s) => s.from !== input.object);
    const inChange = new Set(env.review.change.items.map((i) => i.key));
    const lines = sites.slice(0, 40).map((s) => {
      const what = s.ref.member ? `${s.ref.memberKind ?? "member"} ${s.ref.member}` : s.ref.kind;
      return `  ${s.from}${s.line ? ` line ${s.line}` : ""}: ${what}${inChange.has(s.from) ? "  (in this change)" : ""}`;
    });
    return {
      text: `${sites.length} use(s) of ${name} in ${env.review.target.sid} after the change${sites.length > 40 ? " (first 40)" : ""}:\n${lines.join("\n") || "  none"}`,
      summary: `${name}: ${sites.length} use(s)`,
    };
  },
};

const targetState: ToolDef = {
  name: "target_state",
  description:
    "The target system: role, client, component levels, and the active version of objects before and after the change.",
  signature: '{"objects": ["CLAS:ZCL_X"]}',
  input: z.object({ objects: z.array(ObjectKey).max(20).optional() }),
  run(env, input: { objects?: string[] }) {
    const { review } = env;
    const t = review.target;
    const keys = input.objects ?? review.change.items.map((i) => i.key);
    const rows = keys.map((k) => {
      const before = review.before.get(k);
      const after = review.after.get(k);
      return `  ${k}: ${before === undefined ? "missing" : `v${before}`} -> ${after === undefined ? "missing" : `v${after}`}`;
    });
    const planned = review.gate.plannedOrder;
    return {
      text: [
        `${t.sid}: ${t.role}, client ${t.client}, line ${t.line}`,
        `Components: ${Object.entries(t.components)
          .map(([c, l]) => `${c} ${l}`)
          .join(", ")}`,
        `Planned import order: ${planned.join(", ")}`,
        "Objects (before -> after this change):",
        ...rows,
      ].join("\n"),
      summary: `${t.sid} state for ${keys.length} object(s)`,
    };
  },
};

const runChecks: ToolDef = {
  name: "run_checks",
  description:
    "The deterministic gate's decision, predicted return code and findings. They are correct; build on them, don't repeat them.",
  signature: "{}",
  input: z.object({}),
  run(env) {
    const g = env.review.gate;
    const lines = g.findings
      .slice(0, 50)
      .map(
        (f) =>
          `  ${f.severity} ${f.check}${f.object ? ` ${f.object}` : ""}${f.line ? ` line ${f.line}` : ""}${f.ref ? ` (ref ${f.ref})` : ""}: ${f.message}`,
      );
    return {
      text: `Gate decision ${g.decision}, predicted RC ${g.rc}, ${g.findings.length} finding(s):\n${lines.join("\n") || "  none"}`,
      summary: `${g.decision}, ${g.findings.length} finding(s)`,
    };
  },
};

const searchCode: ToolDef = {
  name: "search_code",
  description:
    "Searches the code in the target after the change (methods, forms, function modules) for a question or identifiers.",
  signature: '{"query": "who reads ZSD_PRICE_COND", "limit": 5}',
  input: z.object({ query: z.string().min(2).max(300), limit: z.int().min(1).max(8).optional() }),
  async run(env, input: { query: string; limit?: number }) {
    if (!env.retriever) throw new ToolError("code search is not available for this review");
    const hits = await env.retriever.search(input.query, input.limit ?? 5);
    const blocks = hits.map((h, i) => {
      const lines = h.text.split("\n").slice(0, 40);
      if (env.review.reviewed.has(h.key) && env.review.after.get(h.key) !== undefined)
        env.evidence.show(
          h.key,
          lines.map((_, k) => h.from + k),
        );
      return `#${i + 1} ${h.key} ${h.name} (lines ${h.from}-${h.to}, score ${h.score})\n${wrapUntrusted(h.key, numbered(lines, h.from))}`;
    });
    return {
      text: `${hits.length} result(s) for "${input.query}" (${env.retriever.legs.join(" + ")}):\n${blocks.join("\n")}`,
      summary: `"${input.query.slice(0, 40)}": ${hits.length} hit(s)`,
    };
  },
};

const searchIncidents: ToolDef = {
  name: "search_incidents",
  description: "Past production incidents that mention given objects or symptoms.",
  signature: '{"query": "pricing dump ZCL_SD_PRICING", "limit": 5}',
  input: z.object({ query: z.string().min(2).max(300), limit: z.int().min(1).max(10).optional() }),
  async run(env, input: { query: string; limit?: number }) {
    if (!env.incidents)
      return { text: "No incident history is connected to this workspace.", summary: "no incident source" };
    const hits = await env.incidents.search(input.query, input.limit ?? 5);
    return {
      text: hits.length
        ? hits
            .map(
              (h) =>
                `${h.id} (${h.date}) ${h.title} [${h.objects.join(", ")}]\n${wrapUntrusted(h.id, h.summary)}`,
            )
            .join("\n")
        : `No incidents match "${input.query}".`,
      summary: `${hits.length} incident(s)`,
    };
  },
};

const cleanCoreStatus: ToolDef = {
  name: "clean_core_status",
  description:
    "Clean-core level (A released API, B classic API, C internal, D not to use or a write to an SAP table) of each SAP object the changed code uses, with successors.",
  signature: '{"object": "PROG:ZR_X"}',
  input: z.object({ object: ObjectKey.optional() }),
  run(env, input: { object?: string }) {
    const { review } = env;
    const customer = resolveConfig(review.index.landscape.config).customerNamespace;
    const keys = input.object
      ? [input.object]
      : review.change.items.filter((i) => i.op === "modify").map((i) => i.key);
    // Without the repository every SAP object reads as not classified: say "unknown" instead.
    const catalog: CleanCoreCatalog = env.cleanCore ?? { get: () => undefined };
    const rows: string[] = [];
    const seen = new Set<string>();
    for (const key of keys) {
      const item = review.change.items.find((i) => i.key === key);
      const v = item?.v ?? review.after.get(key);
      for (const u of objectCleanCore(key, review.index.version(key, v), { catalog, customer }).uses) {
        const id = `${u.object}|${u.write ? "w" : "r"}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const what = env.cleanCore ? `Level ${u.level}, ${REASON_TEXT[u.reason]}` : "state unknown";
        const succ = u.successors.length > 0 ? `; successor ${u.successors.join(", ")}` : "";
        rows.push(`  ${u.name} (${u.object}${u.write ? ", written" : ""}): ${what}${succ}`);
      }
    }
    if (rows.length === 0)
      return { text: "The changed code uses no SAP objects.", summary: "no SAP objects used" };
    const note = env.cleanCore
      ? ""
      : "\n(The Cloudification Repository is not loaded, so states are unknown.)";
    return {
      text: `SAP objects used (${rows.length}):\n${rows.join("\n")}${note}`,
      summary: `${rows.length} SAP object use(s)`,
    };
  },
};

const simulateImport: ToolDef = {
  name: "simulate_import",
  description:
    "Simulates importing the planned order, this change included, into the target: return code and blockers per transport.",
  signature: "{}",
  input: z.object({}),
  run(env) {
    const { review } = env;
    const sim = simulateImports(review.index.landscape, {
      order: review.gate.plannedOrder,
      systems: [review.target.sid],
    });
    const rows = sim.systems.flatMap((s) =>
      s.imports.map(
        (i) =>
          `  ${i.transport} into ${s.system}: ${i.status}${i.rc !== null ? `, RC ${i.rc}` : ""}${i.blockers.length ? `; ${i.blockers.map((b) => `${b.check}${b.object ? ` ${b.object}` : ""}${b.line ? ` line ${b.line}` : ""}`).join("; ")}` : ""}`,
      ),
    );
    return {
      text: `Simulated import, highest RC ${sim.maxRc}:\n${rows.join("\n")}`,
      summary: `max RC ${sim.maxRc}`,
    };
  },
};

export const TOOLS: readonly ToolDef[] = [
  getChange,
  diff,
  getSource,
  runChecks,
  whereUsed,
  targetState,
  searchCode,
  simulateImport,
  cleanCoreStatus,
  searchIncidents,
];

export const TOOL_NAMES = TOOLS.map((t) => t.name) as [string, ...string[]];

/** The tool list as the agent's prompt shows it. */
export function toolCatalog(tools: readonly ToolDef[] = TOOLS): string {
  return tools.map((t) => `- ${t.name} ${t.signature}: ${t.description}`).join("\n");
}
