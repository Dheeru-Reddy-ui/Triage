import { createRoute, z } from "@hono/zod-openapi";
import {
  type AiRouter,
  type CleanCoreLookup,
  codeRetriever,
  type Retriever,
  type ReviewEvent,
  type ReviewOutcome,
  review,
  reviewContext,
  stateHash,
} from "@triage/ai";
import { isIntegrationChange, type Landscape } from "@triage/core";
import {
  type Allowance,
  actorOf,
  dispatchWebhooks,
  event,
  getReview,
  incidentMemory,
  integrationGate,
  type KeySource,
  listReviews,
  type Principal,
  requirePermission,
  reserveSharedAi,
  saveReview,
  usedModel,
  type WorkspaceContext,
} from "@triage/services";
import { streamSSE } from "hono/streaming";
import type { LandscapeSource } from "./landscape";
import { quotaExhausted } from "./monitor";
import { type App, type Platform, principalOf } from "./platform";

/**
 * Reviews (plans P4, P6): run the gate and the review agent on one change for one target, as JSON or
 * as a live trace over server-sent events. Every review is stored in the caller's workspace.
 *
 * Which model may answer: a workspace that brought its own keys runs on them alone (its own capacity,
 * D.9); otherwise the shared key, while today's quota lasts (B.4, D.8); after that the deterministic
 * gate decides alone and the review says why. The workspace's data mode (D.7) limits the providers.
 * Until a workspace connects its own systems, it reviews the seeded sample landscape.
 */

export interface ReviewDeps {
  landscape: () => Landscape;
  /** Loads what a review against a target reads (the real landscape's code comes from git). */
  prepare?: ((target: string) => Promise<void>) | undefined;
  /** Where the landscape comes from, for people. */
  about?: string | undefined;
  /** The router on TRiage's shared keys, when the server has any. */
  router?: AiRouter | undefined;
  /** Why there is no shared router (shown with the offline explanation). */
  offlineReason?: string | undefined;
  /** apps/ml, for Prompt Guard 2. */
  guardUrl?: string | undefined;
  /** SAP's Cloudification Repository, for the review agent's clean_core_status tool (P10). */
  cleanCore?: CleanCoreLookup | undefined;
  abstainBelow?: number | undefined;
}

const ReviewRequest = z
  .object({
    change: z.string().min(1).max(40).openapi({ example: "K4DK900231" }),
    target: z.string().min(1).max(10).openapi({ example: "K4P" }),
  })
  .openapi("ReviewRequest");

const Problem = z.object({ error: z.string(), code: z.string().optional() });
const errors = {
  401: { description: "No or bad credentials", content: { "application/json": { schema: Problem } } },
  403: { description: "Not allowed", content: { "application/json": { schema: Problem } } },
  429: { description: "Rate limited", content: { "application/json": { schema: Problem } } },
} as const;

const Outcome = z
  .looseObject({
    id: z.string().openapi({ description: "The stored review" }),
    change: z.string(),
    kind: z.enum(["transport", "iflow", "mta"]).optional().openapi({
      description: "A transport (the 14 checks), an iFlow package or an MTA (the CPI and BTP rules)",
    }),
    target: z.string(),
    decision: z.enum(["PASS", "WARN", "BLOCK"]),
    rc: z.number(),
    needsHuman: z.boolean(),
    basis: z.string(),
    keySource: z.enum(["shared", "byok", "none"]),
  })
  .openapi("ReviewOutcome");

const Summary = z
  .object({
    id: z.string(),
    change: z.string(),
    target: z.string(),
    decision: z.string(),
    needsHuman: z.boolean(),
    provider: z.string().nullable(),
    model: z.string().nullable(),
    via: z.string(),
    actorType: z.string(),
    durationMs: z.number().nullable(),
    createdAt: z.string(),
  })
  .openapi("ReviewSummary");

function quotaReason(a: Allowance, w: WorkspaceContext): string {
  const reset = "00:00 UTC";
  return w.demo
    ? `This demo's ${a.limit} live AI runs for today are used; they come back at ${reset}. The deterministic gate still decided.`
    : `Today's ${a.limit} AI reviews on the shared key are used (they reset at ${reset}). The deterministic gate decided; add a free NVIDIA or Groq key in Settings → Model keys to keep AI reviews on.`;
}

/** A review stopped because its caller went away: not stored, and not an error of the service. */
export class ReviewCancelled extends Error {
  override name = "AbortError";
  constructor() {
    super("the review was cancelled: the caller went away before it finished");
  }
}

export function mountReviews(app: App, deps: ReviewDeps, platform: Platform, land: LandscapeSource): void {
  const indexOf = () => land.index();
  const retrievers = new Map<string, Promise<Retriever>>();

  const problem = (req: { change: string; target: string }): string | undefined => {
    const idx = indexOf();
    if (!idx.transports.has(req.change)) return `unknown change ${req.change}`;
    if (!idx.systems.has(req.target)) return `unknown system ${req.target}`;
    return undefined;
  };

  const run = async (
    p: Principal & { workspace: WorkspaceContext },
    req: { change: string; target: string },
    onEvent?: (e: ReviewEvent) => void,
    signal?: AbortSignal,
  ): Promise<ReviewOutcome & { id: string; keySource: KeySource }> => {
    const ws = p.workspace;
    await land.prepare(req.target);
    const idx = indexOf();
    const now = platform.now?.() ?? new Date();

    // An iFlow package or MTA: the CPI rules and the MTA and contract diffs decide, with this
    // workspace's parameter values. The agent reads ABAP: it isn't asked, and no AI quota is spent.
    const change = idx.transports.get(req.change);
    const gate =
      change && isIntegrationChange(change)
        ? await integrationGate(platform.db, ws.id, idx.landscape, req)
        : undefined;

    let router: AiRouter | undefined;
    let keySource: KeySource = "none";
    let offlineReason = deps.offlineReason;
    let release: (() => Promise<void>) | undefined;
    const own = gate ? undefined : await platform.routers.get(ws.id);
    if (own) {
      router = own.router;
      keySource = "byok";
    } else if (deps.router && !gate) {
      const r = await reserveSharedAi(platform.db, ws, now);
      if (r.ok) {
        router = deps.router;
        keySource = "shared";
        release = r.release;
      } else {
        quotaExhausted();
        offlineReason = quotaReason(r.allowance, ws);
      }
    }

    let outcome: ReviewOutcome;
    try {
      let retriever: Retriever | undefined;
      if (router) {
        const ctx = reviewContext(idx, req);
        const key = stateHash(ctx);
        let built = retrievers.get(key);
        if (!built) {
          built = codeRetriever(ctx);
          retrievers.set(key, built);
        }
        retriever = await built;
      }
      outcome = await review({
        landscape: idx,
        request: req,
        gate,
        router,
        offlineReason,
        retriever,
        guard: deps.guardUrl ? { url: deps.guardUrl } : undefined,
        cleanCore: deps.cleanCore,
        incidents: p.permissions.has("releases:read") ? incidentMemory(platform.db, ws.id) : undefined,
        abstainBelow: deps.abstainBelow,
        workspace: ws.id,
        mode: ws.dataMode,
        onEvent,
        signal,
      });
    } catch (e) {
      await release?.();
      throw e;
    }
    // Only a live model call spends the shared quota; a cache hit or the offline floor gives it back.
    const live = usedModel(outcome);
    if (!live) await release?.();
    // The caller went away mid-review (a closed tab, a refresh): the AI's part was cut short, so the
    // review isn't stored as if no model had answered. The next visit runs it again.
    if (signal?.aborted) throw new ReviewCancelled();
    const recorded: KeySource = live ? keySource : "none";
    const id = await saveReview(platform.db, ws.id, outcome, {
      via: p.kind === "token" ? "api" : ws.demo ? "demo" : "ui",
      ...actorOf(p),
      keySource: recorded,
      mode: ws.dataMode,
      at: now,
    });
    if (platform.workflows)
      await dispatchWebhooks(platform.db, ws.id, platform.workflows).catch(() =>
        console.warn("Webhook dispatch pending"),
      );
    // Open screens of this workspace refresh their lists; the event names the change, not its content.
    await platform.bus
      ?.publish(
        event("review.completed", ws.id, {
          id,
          change: outcome.change,
          target: outcome.target,
          decision: outcome.decision,
        }),
      )
      .catch(() => {});
    return { id, ...outcome, keySource: recorded };
  };

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/reviews",
      tags: ["reviews"],
      summary: "Review one change for one target",
      description:
        "Runs the 14 deterministic checks, the prompt-injection screen and the review agent, and stores the review. The rules decide; an AI-only BLOCK counts only with checked citations and a verifier from another lab. Needs reviews:write.",
      request: { body: { content: { "application/json": { schema: ReviewRequest } }, required: true } },
      responses: {
        200: { description: "The review", content: { "application/json": { schema: Outcome } } },
        404: {
          description: "Unknown change or system",
          content: { "application/json": { schema: Problem } },
        },
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "reviews:write");
      const req = c.req.valid("json");
      const err = problem(req);
      if (err) return c.json({ error: err }, 404);
      const outcome = await run(p, req, undefined, c.req.raw.signal);
      return c.json({ ...outcome }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/reviews",
      tags: ["reviews"],
      summary: "The workspace's reviews, newest first",
      request: {
        query: z.object({
          limit: z.coerce.number().int().min(1).max(200).optional(),
          before: z.iso.datetime().optional(),
        }),
      },
      responses: {
        200: {
          description: "Reviews",
          content: { "application/json": { schema: z.object({ reviews: z.array(Summary) }) } },
        },
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "reviews:read");
      const q = c.req.valid("query");
      const reviews = await listReviews(platform.db, p.workspace.id, {
        limit: q.limit,
        before: q.before ? new Date(q.before) : undefined,
      });
      return c.json({ reviews }, 200);
    },
  );

  // EventSource can only GET, so the stream takes the request as query parameters. Registered before
  // /v1/reviews/{id}, which would otherwise take `stream` for an id.
  app.get("/v1/reviews/stream", (c) => {
    const p = principalOf(c);
    requirePermission(p, "reviews:write");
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
        const outcome = await run(p, parsed.data, (e) => void send(e.type, e), abort.signal);
        await send("result", outcome);
      } catch (e) {
        // Nobody is listening any more: nothing to send.
        if (abort.signal.aborted) return;
        await send("error", { error: e instanceof Error ? e.message : "review failed" });
      }
    });
  });

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/reviews/{id}",
      tags: ["reviews"],
      summary: "One stored review, as it was returned",
      request: { params: z.object({ id: z.uuid() }) },
      responses: {
        200: { description: "The review", content: { "application/json": { schema: Outcome } } },
        404: { description: "Not in this workspace", content: { "application/json": { schema: Problem } } },
        ...errors,
      },
    }),
    async (c) => {
      const p = principalOf(c);
      requirePermission(p, "reviews:read");
      const r = await getReview(platform.db, p.workspace.id, c.req.valid("param").id);
      if (!r) return c.json({ error: "no such review in this workspace" }, 404);
      return c.json({ ...(r.result as z.infer<typeof Outcome>), id: r.id }, 200);
    },
  );
}
