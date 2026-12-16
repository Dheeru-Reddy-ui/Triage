import type { ObjectVersion } from "@triage/core";
import { type AbapSource, analyze, bare } from "./abap";

/**
 * One repository at its HEAD, as the mutation operators see it: every object's files, its main
 * ABAP source parsed on demand, and two indexes that make "who else uses this name" cheap.
 */

export interface SnapshotObject {
  key: string;
  type: string;
  name: string;
  package: string;
  version: ObjectVersion;
}

const CODE_TYPES = new Set(["CLAS", "INTF", "PROG"]);

/** The object's main ABAP file: `zcl_x.clas.abap`, not `zcl_x.clas.locals_imp.abap`. */
export function mainFile(type: string, files: Record<string, string> | undefined): string | undefined {
  if (!files) return undefined;
  const suffix = `.${type.toLowerCase()}.abap`;
  return Object.keys(files)
    .filter((n) => n.endsWith(suffix) && n.indexOf(".") === n.length - suffix.length)
    .sort()[0];
}

export class Snapshot {
  readonly objects = new Map<string, SnapshotObject>();
  private readonly parsed = new Map<string, AbapSource | null>();
  private declCounts?: Map<string, number>;
  private tokenIndex?: Map<string, Set<string>>;
  private otherWords?: Set<string>;

  constructor(
    readonly repo: string,
    objects: SnapshotObject[],
  ) {
    for (const o of [...objects].sort((a, b) => a.key.localeCompare(b.key))) this.objects.set(o.key, o);
  }

  get(key: string): SnapshotObject | undefined {
    return this.objects.get(key);
  }

  mainFile(key: string): string | undefined {
    const o = this.objects.get(key);
    return o ? mainFile(o.type, o.version.files) : undefined;
  }

  /** Parsed main source, or undefined for objects without one (DDIC, binary, unparsable). */
  source(key: string): AbapSource | undefined {
    if (!this.parsed.has(key)) {
      const o = this.objects.get(key);
      const file = this.mainFile(key);
      const text = file ? o?.version.files?.[file] : undefined;
      let src: AbapSource | null = null;
      if (text !== undefined && o && CODE_TYPES.has(o.type)) {
        const a = analyze(text.replace(/\r\n/g, "\n"));
        src = a.unknown === 0 ? a : null;
      }
      this.parsed.set(key, src);
    }
    return this.parsed.get(key) ?? undefined;
  }

  /** Code objects whose main source parses completely, in key order. */
  codeKeys(): string[] {
    return [...this.objects.values()]
      .filter((o) => CODE_TYPES.has(o.type) && this.source(o.key))
      .map((o) => o.key);
  }

  ofType(type: string): SnapshotObject[] {
    return [...this.objects.values()].filter((o) => o.type === type);
  }

  /** How many main sources declare a method (or interface method) with this name. */
  declarations(name: string): number {
    if (!this.declCounts) {
      const counts = new Map<string, number>();
      for (const key of this.codeKeys()) {
        for (const s of this.source(key)?.stmts ?? []) {
          if (s.kind !== "MethodDef") continue;
          const t = s.tokens;
          const i = t.findIndex((x, j) => j > 0 && x.kind === "id" && t[j - 1]?.kind !== "colon");
          const n = bare(t[i]?.str ?? "");
          if (n) counts.set(n, (counts.get(n) ?? 0) + 1);
        }
      }
      this.declCounts = counts;
    }
    return this.declCounts.get(name) ?? 0;
  }

  /** Objects whose main source has `name` as a code token (not in strings or comments). */
  usersOf(name: string): string[] {
    if (!this.tokenIndex) {
      const index = new Map<string, Set<string>>();
      for (const key of this.codeKeys())
        for (const s of this.source(key)?.stmts ?? [])
          for (const t of s.tokens) {
            if (t.kind !== "id") continue;
            const n = bare(t.str);
            const set = index.get(n) ?? new Set<string>();
            set.add(key);
            index.set(n, set);
          }
      this.tokenIndex = index;
    }
    return [...(this.tokenIndex.get(name) ?? [])].sort();
  }

  /**
   * Whether `name` appears in ABAP code outside the main sources: local class includes, test classes,
   * function group includes. A reference there can't be labeled with an exact line.
   */
  mentionedElsewhere(name: string): boolean {
    if (!this.otherWords) {
      const words = new Set<string>();
      for (const o of this.objects.values()) {
        const main = mainFile(o.type, o.version.files);
        for (const [file, text] of Object.entries(o.version.files ?? {})) {
          // XML lists component descriptions by name; only code counts.
          if (file === main || !file.endsWith(".abap")) continue;
          for (const m of text.matchAll(/[A-Za-z_/][A-Za-z0-9_/]*/g)) words.add(m[0].toUpperCase());
        }
      }
      this.otherWords = words;
    }
    return this.otherWords.has(name);
  }
}
