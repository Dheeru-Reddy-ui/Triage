import type {
  ChangeSet,
  Landscape,
  ObjectType,
  ObjectVersion,
  RepoObject,
  SystemInfo,
  SystemState,
} from "./types";

/** Active version per object key; a missing key means the object does not exist. */
export type ActiveMap = ReadonlyMap<string, number>;

export function splitKey(key: string): { type: ObjectType; name: string } {
  return { type: key.slice(0, 4) as ObjectType, name: key.slice(5) };
}

export function objectName(key: string): string {
  return key.slice(5);
}

export function objectType(key: string): ObjectType {
  return key.slice(0, 4) as ObjectType;
}

/**
 * Active versions per system, the same rules as the scenario loader:
 *  1. `all: n` activates version n of every object whose version n has no transport;
 *  2. transports imported into the system apply in import order (`at`, else export time, else
 *     declaration order); deletions remove the object;
 *  3. explicit `objects` entries override (0 = absent).
 */
export function deriveActive(L: Landscape, sid: string): Map<string, number> {
  const st: SystemState | undefined = L.state[sid];
  const active = new Map<string, number>();
  if (st?.all !== undefined && st.all > 0) {
    for (const o of L.objects) {
      const v = o.versions.find((x) => x.v === st.all);
      if (v && !v.transport && !v.deleted) active.set(o.key, v.v);
    }
  }
  const imports = L.transports
    .map((t, idx) => ({ t, idx, imp: t.imported[sid] }))
    .filter((x) => x.imp !== undefined)
    .sort((a, b) => {
      const ka = a.imp?.at ?? a.t.exportedAt ?? "";
      const kb = b.imp?.at ?? b.t.exportedAt ?? "";
      return ka === kb ? a.idx - b.idx : ka < kb ? -1 : 1;
    });
  for (const { t } of imports) {
    for (const item of t.items) {
      if (item.op === "delete") active.set(item.key, 0);
      else if (item.v !== undefined) active.set(item.key, item.v);
    }
  }
  if (st) for (const [key, v] of Object.entries(st.objects)) active.set(key, v);
  for (const [k, v] of [...active]) if (v === 0) active.delete(k);
  return active;
}

/** Read-only lookups over a landscape. Cheap to build; checks share one per review. */
export class LandscapeIndex {
  readonly objects = new Map<string, RepoObject>();
  readonly transports = new Map<string, ChangeSet>();
  readonly systems = new Map<string, SystemInfo>();
  /** Declaration order of transports, the last tie-breaker for ordering. */
  readonly order = new Map<string, number>();
  private readonly activeCache = new Map<string, Map<string, number>>();

  constructor(readonly landscape: Landscape) {
    for (const o of landscape.objects) this.objects.set(o.key, o);
    landscape.transports.forEach((t, i) => {
      this.transports.set(t.id, t);
      this.order.set(t.id, i);
    });
    for (const s of landscape.systems) this.systems.set(s.sid, s);
  }

  version(key: string, v: number | undefined): ObjectVersion | undefined {
    if (v === undefined) return undefined;
    return this.objects.get(key)?.versions.find((x) => x.v === v);
  }

  packageOf(key: string): string | undefined {
    return this.objects.get(key)?.package;
  }

  active(sid: string): Map<string, number> {
    let a = this.activeCache.get(sid);
    if (!a) {
      a = deriveActive(this.landscape, sid);
      this.activeCache.set(sid, a);
    }
    return a;
  }

  transport(id: string): ChangeSet {
    const t = this.transports.get(id);
    if (!t) throw new Error(`unknown transport ${id}`);
    return t;
  }

  system(sid: string): SystemInfo {
    const s = this.systems.get(sid);
    if (!s) throw new Error(`unknown system ${sid}`);
    return s;
  }

  /** Export order: exportedAt, then declaration order. */
  compareExport = (a: string, b: string): number => {
    const ta = this.transports.get(a)?.exportedAt ?? "";
    const tb = this.transports.get(b)?.exportedAt ?? "";
    if (ta !== tb) {
      if (ta === "") return 1;
      if (tb === "") return -1;
      return ta < tb ? -1 : 1;
    }
    return (this.order.get(a) ?? 0) - (this.order.get(b) ?? 0);
  };

  isImported(id: string, sid: string): boolean {
    return this.transports.get(id)?.imported[sid] !== undefined;
  }

  /** Policy default pipeline: released transports not yet imported into the target, in export order. */
  defaultQueue(sid: string): string[] {
    return this.landscape.transports
      .filter((t) => t.status === "released" && t.imported[sid] === undefined)
      .map((t) => t.id)
      .sort(this.compareExport);
  }

  /** Transports that carry a given object, with the version they carry (deletions carry 0). */
  carriers(key: string): Array<{ transport: ChangeSet; v: number; op: "modify" | "delete" }> {
    const out: Array<{ transport: ChangeSet; v: number; op: "modify" | "delete" }> = [];
    for (const t of this.landscape.transports) {
      for (const i of t.items) if (i.key === key) out.push({ transport: t, v: i.v ?? 0, op: i.op });
    }
    return out;
  }
}

/** The active map of a system after importing a change on top of it. */
export function applyChange(active: ActiveMap, change: ChangeSet): Map<string, number> {
  const out = new Map(active);
  for (const item of change.items) {
    if (item.op === "delete") out.delete(item.key);
    else if (item.v !== undefined) out.set(item.key, item.v);
  }
  return out;
}
