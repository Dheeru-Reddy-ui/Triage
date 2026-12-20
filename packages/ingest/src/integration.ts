import { parseCds } from "./btp/cds";
import { parseEdmx } from "./btp/edmx";
import { parseMta } from "./btp/mta";

type Meta = Record<string, unknown>;
type Entry = Record<string, unknown>;

interface LandscapeLike {
  objects: ReadonlyArray<{ key: string; versions: ReadonlyArray<{ v: number; meta?: Meta | undefined }> }>;
}

/** A map merged over another; a key set to null is removed. */
function mergeMap(base: unknown, over: unknown): Record<string, unknown> | undefined {
  if (base === undefined && over === undefined) return undefined;
  const out: Record<string, unknown> = { ...(base as Entry | undefined) };
  for (const [k, v] of Object.entries((over as Entry | undefined) ?? {})) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** List entries merged by key (`id`, `path`): properties merge, `remove: true` drops an entry. */
function mergeList(base: unknown, over: unknown, key: string): Entry[] | undefined {
  if (over === undefined) return base as Entry[] | undefined;
  const out = ((base as Entry[] | undefined) ?? []).map((e) => ({ ...e }));
  for (const o of over as Entry[]) {
    const i = out.findIndex((e) => e[key] === o[key]);
    if (o.remove === true) {
      if (i >= 0) out.splice(i, 1);
      continue;
    }
    if (i < 0) {
      out.push(o);
      continue;
    }
    const b = out[i] as Entry;
    const merged: Entry = { ...b, ...o };
    if (b.properties !== undefined || o.properties !== undefined)
      merged.properties = mergeMap(b.properties, o.properties);
    if (b.loop !== undefined && o.loop === null) delete merged.loop;
    out[i] = merged;
  }
  return out;
}

/** An iFlow spec merged over an earlier one: scalars replace, maps merge, list entries merge by id or path. */
export function mergeIflowSpec(base: Entry, over: Entry): Entry {
  const out: Entry = { ...base, ...over };
  for (const k of ["properties", "parameters", "hashes"]) {
    const m = mergeMap(base[k], over[k]);
    if (m !== undefined) out[k] = m;
  }
  for (const [k, key] of [
    ["adapters", "id"],
    ["steps", "id"],
    ["scripts", "path"],
    ["processes", "id"],
  ] as const) {
    const l = mergeList(base[k], over[k], key);
    if (l !== undefined) out[k] = l;
  }
  return out;
}

/**
 * An object version's meta written as a change to an earlier version of the same object
 * (`meta: { extends: 1, iflow: { adapters: [{ id: MessageFlow_2, properties: { ... } }] } }`): the
 * iFlow spec merges (see mergeIflowSpec), `cds` and `files` merge by path (null removes a file),
 * anything else replaces. Golden cases use it to say only what the change touches.
 */
export function mergeMeta(base: Meta, over: Meta): Meta {
  const { extends: _e, ...rest } = over;
  const out: Meta = { ...base, ...rest };
  if (base.iflow && over.iflow) out.iflow = mergeIflowSpec(base.iflow as Entry, over.iflow as Entry);
  for (const k of ["cds", "files"]) if (base[k] && over[k]) out[k] = mergeMap(base[k], over[k]);
  return out;
}

/**
 * Turns the text a scenario or fixture keeps in its object versions' `meta` into the models the
 * integration review reads: `mta` (mta.yaml text), `edmx` (EDMX XML) and `cds` (CDS files by path),
 * and resolves metas that extend an earlier version. Models already parsed are left as they
 * are. Returns a copy; the input is not changed.
 */
export function prepareIntegration<L extends LandscapeLike>(landscape: L): L {
  const resolved = new Map<string, Meta>();
  const metaOf = (key: string, v: number, seen: Set<string>): Meta | undefined => {
    const id = `${key}@${v}`;
    const done = resolved.get(id);
    if (done) return done;
    if (seen.has(id)) throw new Error(`${key} v${v}: meta extends itself`);
    const meta = landscape.objects.find((o) => o.key === key)?.versions.find((x) => x.v === v)?.meta;
    if (!meta) return undefined;
    let out = meta;
    if (typeof meta.extends === "number") {
      const base = metaOf(key, meta.extends, new Set([...seen, id]));
      if (!base) throw new Error(`${key} v${v}: meta extends v${meta.extends}, which has none`);
      out = mergeMeta(base, meta);
    }
    resolved.set(id, out);
    return out;
  };
  return {
    ...landscape,
    objects: landscape.objects.map((o) => ({
      ...o,
      versions: o.versions.map((v) => {
        const meta = v.meta ? metaOf(o.key, v.v, new Set()) : undefined;
        if (!meta) return v;
        const next: Meta = { ...meta };
        if (typeof meta.mta === "string") next.mta = parseMta(meta.mta);
        if (typeof meta.edmx === "string") next.edmx = parseEdmx(meta.edmx);
        if (meta.cds && typeof meta.cds === "object" && !Array.isArray(meta.cds))
          next.cds = Object.values(meta.cds as Record<string, string>).map((text) => parseCds(text));
        return { ...v, meta: next };
      }),
    })),
  } as L;
}
