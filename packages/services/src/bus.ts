/**
 * Workspace events (plan P7, I.5): what changed in a workspace, so open screens refresh without a
 * reload. The API publishes; every open event stream subscribes to its own workspace.
 *
 * One API process needs only the MemoryBus. With more than one replica, the ValkeyBus fans events out
 * through Valkey pub/sub (`VALKEY_URL`), one channel per workspace. Events say what changed, never the
 * content: ids, a change and its decision, no code, no keys.
 */
import Valkey from "iovalkey";

export type WorkspaceEventType =
  | "review.completed"
  | "release.updated"
  | "tokens.changed"
  | "keys.changed"
  | "workspace.changed"
  | "members.changed";

export const EVENT_TYPES: readonly WorkspaceEventType[] = [
  "review.completed",
  "release.updated",
  "tokens.changed",
  "keys.changed",
  "workspace.changed",
  "members.changed",
];

export interface WorkspaceEvent {
  type: WorkspaceEventType;
  workspaceId: string;
  at: string;
  data?: Record<string, string | number | boolean | null> | undefined;
}

export type Listener = (e: WorkspaceEvent) => void;

export interface EventBus {
  publish(e: WorkspaceEvent): Promise<void>;
  /** Returns the function that stops listening. */
  subscribe(workspaceId: string, fn: Listener): () => void;
  close(): Promise<void>;
}

/** Local fan-out: listeners per workspace. A throwing listener never stops the others. */
class Fanout {
  private readonly subs = new Map<string, Set<Listener>>();

  add(workspaceId: string, fn: Listener): { first: boolean; remove: () => boolean } {
    let set = this.subs.get(workspaceId);
    const first = !set;
    if (!set) {
      set = new Set();
      this.subs.set(workspaceId, set);
    }
    set.add(fn);
    return {
      first,
      // True when the last listener of the workspace left.
      remove: () => {
        const s = this.subs.get(workspaceId);
        if (!s?.delete(fn)) return false;
        if (s.size > 0) return false;
        this.subs.delete(workspaceId);
        return true;
      },
    };
  }

  deliver(e: WorkspaceEvent): void {
    for (const fn of [...(this.subs.get(e.workspaceId) ?? [])]) {
      try {
        fn(e);
      } catch {
        // A broken stream must not stop the others.
      }
    }
  }

  get workspaces(): number {
    return this.subs.size;
  }

  clear(): void {
    this.subs.clear();
  }
}

export class MemoryBus implements EventBus {
  private readonly fan = new Fanout();

  async publish(e: WorkspaceEvent): Promise<void> {
    this.fan.deliver(e);
  }

  subscribe(workspaceId: string, fn: Listener): () => void {
    const { remove } = this.fan.add(workspaceId, fn);
    return () => void remove();
  }

  async close(): Promise<void> {
    this.fan.clear();
  }
}

const CHANNEL = "triage:events:";

/** Parses a message from Valkey; anything malformed, or for another workspace, is dropped. */
export function parseEvent(channel: string, raw: string): WorkspaceEvent | undefined {
  if (!channel.startsWith(CHANNEL)) return undefined;
  try {
    const e = JSON.parse(raw) as Partial<WorkspaceEvent>;
    if (typeof e.type !== "string" || !EVENT_TYPES.includes(e.type as WorkspaceEventType)) return undefined;
    if (e.workspaceId !== channel.slice(CHANNEL.length) || typeof e.at !== "string") return undefined;
    if (e.data !== undefined && (typeof e.data !== "object" || e.data === null)) return undefined;
    return e as WorkspaceEvent;
  } catch {
    return undefined;
  }
}

/**
 * Valkey pub/sub: one connection publishes, one subscribes to the channels of the workspaces that
 * have open streams in this process. A message is delivered to local listeners only when it comes
 * back from Valkey, so every replica (this one included) sees events in the same order.
 */
export class ValkeyBus implements EventBus {
  private readonly pub: Valkey;
  private readonly sub: Valkey;
  private readonly fan = new Fanout();

  constructor(url: string, opts: { onError?: (e: Error) => void } = {}) {
    const common = { lazyConnect: false, maxRetriesPerRequest: 2, enableReadyCheck: false };
    this.pub = new Valkey(url, common);
    this.sub = new Valkey(url, common);
    const onError = opts.onError ?? (() => {});
    this.pub.on("error", onError);
    this.sub.on("error", onError);
    this.sub.on("message", (channel: string, raw: string) => {
      const e = parseEvent(channel, raw);
      if (e) this.fan.deliver(e);
    });
  }

  async publish(e: WorkspaceEvent): Promise<void> {
    await this.pub.publish(CHANNEL + e.workspaceId, JSON.stringify(e));
  }

  subscribe(workspaceId: string, fn: Listener): () => void {
    const { first, remove } = this.fan.add(workspaceId, fn);
    if (first) void this.sub.subscribe(CHANNEL + workspaceId).catch(() => {});
    return () => {
      if (remove()) void this.sub.unsubscribe(CHANNEL + workspaceId).catch(() => {});
    };
  }

  async close(): Promise<void> {
    this.fan.clear();
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}

/** VALKEY_URL set: Valkey pub/sub; otherwise in-process. */
export function createBus(url?: string, onError?: (e: Error) => void): EventBus {
  return url ? new ValkeyBus(url, { onError }) : new MemoryBus();
}

export function event(
  type: WorkspaceEventType,
  workspaceId: string,
  data?: WorkspaceEvent["data"],
  now = new Date(),
): WorkspaceEvent {
  return { type, workspaceId, at: now.toISOString(), ...(data ? { data } : {}) };
}
