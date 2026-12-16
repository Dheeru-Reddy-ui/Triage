import { isCodeKey, sourceOf } from "@triage/core";
import { type ReviewContext, splitLines } from "./context";
import { type Chunk, chunkSource, type Embedder, HybridRetriever, type Reranker } from "./retrieval";

/**
 * The code search index of a review: every code object active in the target once the change is
 * imported, chunked by structure. Built per target state; the API keeps one per state hash.
 */
export function codeChunks(ctx: ReviewContext): Chunk[] {
  const chunks: Chunk[] = [];
  for (const [key, v] of ctx.after) {
    if (!isCodeKey(key)) continue;
    const source = sourceOf(ctx.index.version(key, v));
    if (source !== undefined) chunks.push(...chunkSource(key, splitLines(source)));
  }
  return chunks;
}

export function codeRetriever(
  ctx: ReviewContext,
  opts: { embedder?: Embedder | undefined; reranker?: Reranker | undefined } = {},
): Promise<HybridRetriever> {
  return HybridRetriever.build(codeChunks(ctx), opts);
}
