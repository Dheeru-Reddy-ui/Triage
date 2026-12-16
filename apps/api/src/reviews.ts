import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type AiRouter,
  codeRetriever,
  type Retriever,
  type ReviewEvent,
  type ReviewOutcome,
  review,
  reviewContext,
  stateHash,
} from "@triage/ai";
import { type Landscape, LandscapeIndex } from "@triage/core";
import { streamSSE } from "hono/streaming";

/**
 * Reviews (plan P4): run the gate and the review agent on one change for one target, as JSON or as
 * a live trace over server-sent events. Until P6 adds tenancy and tokens, the landscape is the demo
 * landscape the server was started with.
 */

export interface ReviewDeps {
  landscape: () => Landscape;
  router?: AiRouter | undefined;
  /** Why there is no router (shown with the offline explanation). */
  offlineReason?: string | undefined;
  /** apps/ml, for Prompt Guard 2. */
  guardUrl?: string | undefined;
  abstainBelow?: number | undefined;
}

const ReviewRequest = z
  .object({
    change: z.string().min(1).max(40).openapi({ example: "K4DK900231" }),
    target: z.string().min(1).max(10).openapi({ example: "K4P" }),
  })
  .openapi("ReviewRequest");

const Problem = z.object({ error: z.string() }).openapi("Problem");

const ChangeSummary = z
  .object({
    id: z.string(),
    kind: z.string(),
    author: z.string(),
    ticket: z.string().optional(),
    description: z.string(),
    status: z.string(),
    exportedAt: z.string().optional(),
    objects: z.array(z.string()),
  })
  .openapi("ChangeSummary");

const ChangeList = z
  .object({
    systems: z.array(z.object({ sid: z.string(), role: z.string(), client: z.string() })),
    changes: z.array(ChangeSummary),
  })
  .openapi("ChangeList");

const Outcome = z
  .looseObject({
    change: z.string(),
    target: z.string(),
    decision: z.enum(["PASS", "WARN", "BLOCK"]),
    rc: z.number(),
    needsHuman: z.boolean(),
    basis: z.string(),
  })
  .openapi("ReviewOutcome");

export function mountReviews(app: OpenAPIHono, deps: ReviewDeps): void {
  let index: LandscapeIndex | undefined;
  const indexOf = () => {
    index ??= new LandscapeIndex(deps.landscape());
    return index;
  };
  const retrievers = new Map<string, Promise<Retriever>>();

  const problem = (req: { change: string; target: string }): string | undefined => {
    const idx = indexOf();
    if (!idx.transports.has(req.change)) return `unknown change ${req.change}`;
    if (!idx.systems.has(req.target)) return `unknown system ${req.target}`;
    return undefined;
  };

  const run = async (
    req: { change: string; target: string },
    onEvent?: (e: ReviewEvent) => void,
    signal?: AbortSignal,
  ): Promise<ReviewOutcome> => {
    const idx = indexOf();
    let retriever: Retriever | undefined;
    if (deps.router) {
      const ctx = reviewContext(idx, req);
      const key = stateHash(ctx);
      let built = retrievers.get(key);
      if (!built) {
        built = codeRetriever(ctx);
        retrievers.set(key, built);
      }
      retriever = await built;
    }
    return review({
      landscape: idx,
      request: req,
      router: deps.router,
      offlineReason: deps.offlineReason,
      retriever,
      guard: deps.guardUrl ? { url: deps.guardUrl } : undefined,
      abstainBelow: deps.abstainBelow,
      // The seeded demo is open-source code (D.7 public demo); P6 gives each workspace its own mode.
      mode: "public",
      onEvent,
      signal,
    });
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/changes",
      tags: ["reviews"],
      summary: "Systems and changes in the landscape",
      responses: {
        200: {
          description: "The landscape's systems and changes",
          content: { "application/json": { schema: ChangeList } },
        },
      },
    }),
    (c) => {
      const L = indexOf().landscape;
      return c.json(
        {
          systems: L.systems.map((s) => ({ sid: s.sid, role: s.role, client: s.client })),
          changes: L.transports.map((t) => ({
            id: t.id,
            kind: t.kind,
            author: t.author,
            ticket: t.ticket,
            description: t.description,
            status: t.status,
            exportedAt: t.exportedAt,
            objects: t.items.map((i) => i.key),
          })),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/reviews",
      tags: ["reviews"],
      summary: "Review one change for one target",
      description:
        "Runs the 14 deterministic checks, the prompt-injection screen and the review agent. The rules decide; an AI-only BLOCK counts only with checked citations and a verifier from another lab.",
      request: { body: { content: { "application/json": { schema: ReviewRequest } }, required: true } },
      responses: {
        200: { description: "The review", content: { "application/json": { schema: Outcome } } },
        404: {
          description: "Unknown change or system",
          content: { "application/json": { schema: Problem } },
        },
      },
    }),
    async (c) => {
      const req = c.req.valid("json");
      const err = problem(req);
      if (err) return c.json({ error: err }, 404);
      const outcome = await run(req, undefined, c.req.raw.signal);
      // A fresh object literal: the schema documents the top-level fields and lets the rest through.
      return c.json({ ...outcome }, 200);
    },
  );

  // EventSource can only GET, so the stream takes the request as query parameters.
  app.get("/v1/reviews/stream", (c) => {
    const parsed = ReviewRequest.safeParse({ change: c.req.query("change"), target: c.req.query("target") });
    if (!parsed.success) return c.json({ error: "change and target are required" }, 400);
    const err = problem(parsed.data);
    if (err) return c.json({ error: err }, 404);
    return streamSSE(c, async (stream) => {
      const abort = new AbortController();
      stream.onAbort(() => abort.abort());
      let n = 0;
      let chain = Promise.resolve();
      const send = (event: string, data: unknown) => {
        const id = String(n++);
        chain = chain.then(() => stream.writeSSE({ event, data: JSON.stringify(data), id }));
        return chain;
      };
      try {
        const outcome = await run(parsed.data, (e) => void send(e.type, e), abort.signal);
        await send("result", outcome);
      } catch (e) {
        await send("error", { error: e instanceof Error ? e.message : "review failed" });
      }
    });
  });
}
