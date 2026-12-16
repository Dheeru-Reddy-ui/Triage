/**
 * One router per workspace that brought its own model keys (D.9): its own budgets and breaker, so a
 * workspace's capacity is its own and a rate-limited personal key never trips the shared one.
 * Decrypted keys live in memory for a few minutes at most; adding or removing a key drops the entry.
 */
import type { AiRouter, KeyVault, WorkspaceRouterFactory } from "@triage/ai";
import { ownKeys } from "./keys";

export interface WorkspaceRouter {
  router: AiRouter;
  providers: string[];
}

interface Entry {
  at: number;
  value: Promise<WorkspaceRouter | undefined>;
}

export class WorkspaceRouters {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly vault: KeyVault,
    private readonly factory: WorkspaceRouterFactory | undefined,
    private readonly opts: { max?: number; ttlMs?: number; clock?: () => number } = {},
  ) {}

  /** The workspace's own router, or undefined when it has no keys (or AI is off). */
  get(workspaceId: string): Promise<WorkspaceRouter | undefined> {
    const factory = this.factory;
    if (!factory) return Promise.resolve(undefined);
    const now = (this.opts.clock ?? Date.now)();
    const hit = this.entries.get(workspaceId);
    if (hit && now - hit.at < (this.opts.ttlMs ?? 5 * 60_000)) return hit.value;
    if (this.entries.size >= (this.opts.max ?? 200)) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    const value = ownKeys(this.vault, workspaceId).then((own) =>
      own.providers.length > 0 ? { router: factory.create(own.keys), providers: own.providers } : undefined,
    );
    value.catch(() => this.entries.delete(workspaceId));
    this.entries.delete(workspaceId);
    this.entries.set(workspaceId, { at: now, value });
    return value;
  }

  invalidate(workspaceId: string): void {
    this.entries.delete(workspaceId);
  }
}
