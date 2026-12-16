/**
 * Hybrid retrieval over code (plan P4): chunks follow the code's structure (one method, form,
 * function module or module per chunk, the rest in windows), a BM25 leg for exact identifiers, a
 * dense leg when an embedder is configured, reciprocal rank fusion of the legs, and a cross-encoder
 * rerank when one is configured. The in-memory index serves one landscape; the Postgres version
 * (pgvector plus full-text search) arrives with the database in P6 behind the same interface.
 */

export interface Chunk {
  /** `<object key>#<from>`. */
  id: string;
  key: string;
  /** `METHOD get_price`, `FORM read_data` or `lines 1-60`. */
  name: string;
  from: number;
  to: number;
  text: string;
}

export interface RetrievedChunk extends Chunk {
  score: number;
  /** The legs that ranked it, e.g. ["bm25", "dense"]. */
  legs: string[];
}

export interface Retriever {
  /** Active legs, e.g. ["bm25", "dense:bge-small", "rerank:bge-reranker"]. */
  readonly legs: readonly string[];
  search(query: string, limit?: number): Promise<RetrievedChunk[]>;
}

export interface Embedder {
  name: string;
  /** Queries may get an instruction prefix (Qwen3-Embedding); documents are embedded as they are. */
  embed(texts: string[], kind?: "query" | "document"): Promise<number[][]>;
}

export interface Reranker {
  name: string;
  /** One relevance score per text, higher is better. */
  rerank(query: string, texts: string[]): Promise<number[]>;
}

const BLOCKS: Array<[start: RegExp, end: RegExp, kind: string]> = [
  [/^\s*METHOD\s+([\w~/]+)/i, /^\s*ENDMETHOD\b/i, "METHOD"],
  [/^\s*FORM\s+([\w/]+)/i, /^\s*ENDFORM\b/i, "FORM"],
  [/^\s*FUNCTION\s+([\w/]+)/i, /^\s*ENDFUNCTION\b/i, "FUNCTION"],
  [/^\s*MODULE\s+([\w/]+)/i, /^\s*ENDMODULE\b/i, "MODULE"],
];

const isBlank = (line: string) => line.trim() === "" || /^\s*[*"]/.test(line);

/** Splits a source into chunks that follow its structure. Line numbers are 1-based. */
export function chunkSource(key: string, lines: readonly string[], window = 60): Chunk[] {
  const chunks: Chunk[] = [];
  const make = (from: number, to: number, name: string) =>
    chunks.push({ id: `${key}#${from}`, key, name, from, to, text: lines.slice(from - 1, to).join("\n") });
  let run: number | undefined;
  const flushRun = (end: number) => {
    if (run === undefined) return;
    for (let a = run; a <= end; a += window) {
      const b = Math.min(end, a + window - 1);
      if (!lines.slice(a - 1, b).every(isBlank)) make(a, b, `lines ${a}-${b}`);
    }
    run = undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const block = BLOCKS.find(([start]) => start.test(line));
    if (block) {
      const [start, end, kind] = block;
      let j = i + 1;
      while (j < lines.length && !end.test(lines[j] as string)) j++;
      flushRun(i);
      make(
        i + 1,
        Math.min(j + 1, lines.length),
        `${kind} ${(start.exec(line) as RegExpExecArray)[1]?.toLowerCase()}`,
      );
      i = j;
    } else run ??= i + 1;
  }
  flushRun(lines.length);
  return chunks;
}

/** Lower-case identifiers, plus the parts of compound ones (lv_price -> lv_price, lv, price). */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().match(/[a-z0-9_/~-]+/g) ?? []) {
    const word = raw.replace(/^[-~/]+|[-~/]+$/g, "");
    if (word.length < 2) continue;
    out.push(word);
    const parts = word.split(/[_/~-]+/).filter((p) => p.length >= 2);
    if (parts.length > 1) out.push(...parts);
  }
  return out;
}

export class Bm25 {
  private readonly df = new Map<string, number>();
  private readonly tf: Array<Map<string, number>>;
  private readonly lengths: number[];
  private readonly avg: number;

  constructor(
    docs: readonly string[][],
    private readonly k1 = 1.2,
    private readonly b = 0.75,
  ) {
    this.tf = docs.map((d) => {
      const m = new Map<string, number>();
      for (const t of d) m.set(t, (m.get(t) ?? 0) + 1);
      for (const t of m.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      return m;
    });
    this.lengths = docs.map((d) => d.length);
    this.avg = this.lengths.reduce((s, n) => s + n, 0) / Math.max(1, docs.length);
  }

  search(query: readonly string[], limit: number): Array<{ index: number; score: number }> {
    const n = this.tf.length;
    const terms = [...new Set(query)];
    const scored: Array<{ index: number; score: number }> = [];
    this.tf.forEach((tf, i) => {
      let score = 0;
      for (const t of terms) {
        const f = tf.get(t);
        if (!f) continue;
        const df = this.df.get(t) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score +=
          (idf * f * (this.k1 + 1)) /
          (f + this.k1 * (1 - this.b + (this.b * (this.lengths[i] as number)) / this.avg));
      }
      if (score > 0) scored.push({ index: i, score });
    });
    return scored.sort((a, b) => b.score - a.score || a.index - b.index).slice(0, limit);
  }
}

/** Reciprocal rank fusion: each list contributes 1 / (k + rank) to the items it ranks. */
export function rrf(
  rankings: ReadonlyArray<readonly number[]>,
  k = 60,
): Array<{ index: number; score: number }> {
  const scores = new Map<number, number>();
  for (const list of rankings)
    list.forEach((index, rank) => {
      scores.set(index, (scores.get(index) ?? 0) + 1 / (k + rank + 1));
    });
  return [...scores]
    .map(([index, score]) => ({ index, score }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += (a[i] as number) * (b[i] as number);
    na += (a[i] as number) ** 2;
    nb += (b[i] as number) ** 2;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export class HybridRetriever implements Retriever {
  readonly legs: string[];

  private constructor(
    private readonly chunks: readonly Chunk[],
    private readonly bm25: Bm25,
    private readonly vectors: number[][] | undefined,
    private readonly embedder: Embedder | undefined,
    private readonly reranker: Reranker | undefined,
    private readonly depth: number,
  ) {
    this.legs = [
      "bm25",
      ...(embedder ? [`dense:${embedder.name}`] : []),
      ...(reranker ? [`rerank:${reranker.name}`] : []),
    ];
  }

  static async build(
    chunks: readonly Chunk[],
    opts: { embedder?: Embedder | undefined; reranker?: Reranker | undefined; depth?: number } = {},
  ): Promise<HybridRetriever> {
    const bm25 = new Bm25(chunks.map((c) => tokenize(`${c.key} ${c.name} ${c.text}`)));
    let vectors: number[][] | undefined;
    if (opts.embedder) {
      vectors = [];
      for (let i = 0; i < chunks.length; i += 64)
        vectors.push(
          ...(await opts.embedder.embed(
            chunks.slice(i, i + 64).map((c) => c.text),
            "document",
          )),
        );
    }
    return new HybridRetriever(chunks, bm25, vectors, opts.embedder, opts.reranker, opts.depth ?? 30);
  }

  async search(query: string, limit = 5): Promise<RetrievedChunk[]> {
    const lexical = this.bm25.search(tokenize(query), this.depth).map((r) => r.index);
    const rankings: number[][] = [lexical];
    let dense: number[] = [];
    if (this.embedder && this.vectors) {
      const [q] = await this.embedder.embed([query], "query");
      const vectors = this.vectors;
      dense = vectors
        .map((v, index) => ({ index, score: cosine(q ?? [], v) }))
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, this.depth)
        .map((r) => r.index);
      rankings.push(dense);
    }
    let fused = rrf(rankings).slice(0, this.reranker ? this.depth : limit);
    if (this.reranker && fused.length > 0) {
      const scores = await this.reranker.rerank(
        query,
        fused.map((f) => (this.chunks[f.index] as Chunk).text),
      );
      fused = fused
        .map((f, i) => ({ index: f.index, score: scores[i] ?? 0 }))
        .sort((a, b) => b.score - a.score || a.index - b.index);
    }
    return fused.slice(0, limit).map((f) => ({
      ...(this.chunks[f.index] as Chunk),
      score: Number(f.score.toFixed(4)),
      legs: [...(lexical.includes(f.index) ? ["bm25"] : []), ...(dense.includes(f.index) ? ["dense"] : [])],
    }));
  }
}

/** Embeddings and rerank scores from apps/ml (POST /v1/embed, /v1/rerank) when it serves them. */
export function mlEmbedder(url: string, name: string, f: typeof fetch = fetch): Embedder {
  return {
    name,
    async embed(texts, kind = "document") {
      const res = await f(`${url.replace(/\/$/, "")}/v1/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ texts, kind }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`embed: HTTP ${res.status}`);
      return ((await res.json()) as { vectors: number[][] }).vectors;
    },
  };
}

export function mlReranker(url: string, name: string, f: typeof fetch = fetch): Reranker {
  return {
    name,
    async rerank(query, texts) {
      const res = await f(`${url.replace(/\/$/, "")}/v1/rerank`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, texts }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`rerank: HTTP ${res.status}`);
      return ((await res.json()) as { scores: number[] }).scores;
    },
  };
}
