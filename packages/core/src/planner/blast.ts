import { hash53 } from "../abap/hash";
import { candidateKeys } from "../abap/members";
import { sourceOf } from "../abap/source";
import { buildWhereUsed } from "../graph/where-used";
import { applyChange, LandscapeIndex, objectName, objectType } from "../model/landscape";
import type { Landscape, ObjectVersion } from "../model/types";

/**
 * Blast radius (planner policy v1): who is affected when objects change. Follows the where-used
 * graph backwards from the changed objects and names the entry points people and systems use:
 * executable programs, transactions, service bindings (Fiori apps and APIs) and iFlows.
 */

export type EntryKind = "program" | "transaction" | "fiori_app" | "iflow";

export interface BlastRequest {
  /** System whose where-used graph is followed. */
  system: string;
  /** A change: its objects are the roots, and the graph is the system after importing it. */
  change?: string | undefined;
  /** Roots given directly, as object keys. */
  objects?: string[] | undefined;
  /** Levels of "used by" to follow. Default 6. */
  maxDepth?: number | undefined;
}

export interface BlastNode {
  key: string;
  /** 1 = uses a root directly. */
  depth: number;
  /** From a root to this object. */
  path: string[];
  entry?: EntryKind | undefined;
  /** Transactions: executions in the last 30 days (synthetic). */
  usage30d?: number | undefined;
}

export interface BlastRadius {
  system: string;
  roots: string[];
  /** Every object reached, nearest first. */
  affected: BlastNode[];
  entryPoints: Record<EntryKind, BlastNode[]>;
  /** Sum of the transactions' usage. */
  usage30d: number;
  /** Usage counts are seeded stand-ins until real usage data (ST03N, SUSG) is connected. */
  usageSynthetic: true;
}

/** Seeded executions in the last 30 days for a transaction in a system: 50 to 5,000. */
export function syntheticUsage(system: string, tcode: string): number {
  return 50 + (hash53(`${system}|${tcode.toUpperCase()}`, 20261215) % 4951);
}

function entryKind(key: string, ver: ObjectVersion | undefined): EntryKind | undefined {
  switch (objectType(key)) {
    case "TRAN":
      return "transaction";
    case "SRVB":
      return "fiori_app";
    case "IFLW":
      return "iflow";
    case "PROG": {
      const type = ver?.attrs?.programType;
      if (type === "executable") return "program";
      if (type === undefined && /^\s*(REPORT|PROGRAM)\b/im.test(sourceOf(ver) ?? "")) return "program";
      return undefined;
    }
    default:
      return undefined;
  }
}

export function blastRadius(landscape: Landscape | LandscapeIndex, req: BlastRequest): BlastRadius {
  const idx = landscape instanceof LandscapeIndex ? landscape : new LandscapeIndex(landscape);
  const sid = idx.system(req.system).sid;
  const change = req.change ? idx.transport(req.change) : undefined;
  const active = change ? applyChange(idx.active(sid), change) : idx.active(sid);
  const roots = [...new Set([...(change?.items.map((i) => i.key) ?? []), ...(req.objects ?? [])])].sort();
  const maxDepth = req.maxDepth ?? 6;
  const uses = buildWhereUsed(idx, active);

  const seen = new Map<string, BlastNode>();
  for (const r of roots) seen.set(r, { key: r, depth: 0, path: [r] });
  let frontier = roots.map((r) => seen.get(r) as BlastNode);
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next: BlastNode[] = [];
    for (const node of frontier) {
      for (const u of uses.get(objectName(node.key).toUpperCase()) ?? []) {
        if (seen.has(u.from) || !candidateKeys(u.ref.kind, u.ref.name).includes(node.key)) continue;
        const reached: BlastNode = { key: u.from, depth, path: [...node.path, u.from] };
        seen.set(u.from, reached);
        next.push(reached);
      }
    }
    frontier = next.sort((a, b) => (a.key < b.key ? -1 : 1));
  }

  const affected = [...seen.values()]
    .filter((n) => n.depth > 0)
    .sort((a, b) => a.depth - b.depth || (a.key < b.key ? -1 : 1));
  const entryPoints: Record<EntryKind, BlastNode[]> = {
    program: [],
    transaction: [],
    fiori_app: [],
    iflow: [],
  };
  let usage30d = 0;
  // Roots can be entry points too: a changed report is itself affected.
  for (const n of [...roots.map((r) => seen.get(r) as BlastNode), ...affected]) {
    const kind = entryKind(n.key, idx.version(n.key, active.get(n.key)));
    if (!kind) continue;
    n.entry = kind;
    if (kind === "transaction") {
      n.usage30d = syntheticUsage(sid, objectName(n.key));
      usage30d += n.usage30d;
    }
    entryPoints[kind].push(n);
  }
  return { system: sid, roots, affected, entryPoints, usage30d, usageSynthetic: true };
}
