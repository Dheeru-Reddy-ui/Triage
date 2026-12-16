import type { Evidence } from "../merge";

/**
 * What the review agent was shown (plan D.6 points 2 and 4). The agent sees only line-numbered
 * slices that read-only tools return, so a citation may point only at a line it was shown, in the
 * version under review, or at a tool result by its ID. The citation validator and the merge rule
 * both read this log.
 */

export interface ToolRecord {
  /** `<tool>.<n>`, cited as `tool:<tool>.<n>`. */
  id: string;
  tool: string;
  input: unknown;
  ok: boolean;
  ms: number;
  /** One line for the trace. */
  summary: string;
  /** What the agent read, for the citation validator. */
  text: string;
}

export class EvidenceLog {
  readonly tools: ToolRecord[] = [];
  private readonly counters = new Map<string, number>();
  private readonly shown = new Map<string, Set<number>>();

  /** @param reviewed source lines of each object as the change ships it */
  constructor(readonly reviewed: ReadonlyMap<string, readonly string[]>) {}

  nextId(tool: string): string {
    const n = (this.counters.get(tool) ?? 0) + 1;
    this.counters.set(tool, n);
    return `${tool}.${n}`;
  }

  record(r: ToolRecord): void {
    this.tools.push(r);
  }

  hasTool(id: string): boolean {
    return this.tools.some((t) => t.id === id && t.ok);
  }

  /** Marks lines of a reviewed object as shown; lines outside the object are ignored. */
  show(key: string, lines: Iterable<number>): void {
    const total = this.reviewed.get(key)?.length ?? 0;
    let set = this.shown.get(key);
    for (const n of lines) {
      if (n < 1 || n > total) continue;
      if (!set) {
        set = new Set();
        this.shown.set(key, set);
      }
      set.add(n);
    }
  }

  wasShown(key: string, line: number): boolean {
    return this.shown.get(key)?.has(line) ?? false;
  }

  shownLines(key: string): number[] {
    return [...(this.shown.get(key) ?? [])].sort((a, b) => a - b);
  }

  line(key: string, n: number): string | undefined {
    return this.reviewed.get(key)?.[n - 1];
  }

  /** The evidence the merge rule checks citations against. */
  forMerge(): Evidence {
    return {
      lines: new Map([...this.reviewed].map(([key, lines]) => [key, lines.length])),
      toolResults: new Set(this.tools.filter((t) => t.ok).map((t) => t.id)),
    };
  }
}
