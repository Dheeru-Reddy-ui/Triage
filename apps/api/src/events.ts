import { type EventBus, requirePermission, type WorkspaceEvent } from "@triage/services";
import { streamSSE } from "hono/streaming";
import { type App, principalOf } from "./platform";

/**
 * Workspace events over server-sent events (plan P7, I.5): `review.completed`, `tokens.changed`,
 * `keys.changed`, `workspace.changed`. Open screens refresh what changed. A comment every 25 seconds
 * keeps proxies from closing a quiet stream.
 */
export function mountEvents(app: App, bus: EventBus, heartbeatMs = 25_000): void {
  app.get("/v1/events/stream", (c) => {
    const p = principalOf(c);
    requirePermission(p, "changes:read");
    const workspaceId = p.workspace.id;
    return streamSSE(c, async (stream) => {
      const queue: WorkspaceEvent[] = [];
      let wake: (() => void) | undefined;
      let open = true;
      const stop = bus.subscribe(workspaceId, (e) => {
        queue.push(e);
        wake?.();
      });
      stream.onAbort(() => {
        open = false;
        stop();
        wake?.();
      });
      let n = 0;
      await stream.writeSSE({
        event: "ready",
        data: JSON.stringify({ workspace: workspaceId }),
        id: String(n++),
      });
      while (open) {
        if (queue.length === 0) {
          const quiet = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => resolve(true), heartbeatMs);
            wake = () => {
              clearTimeout(timer);
              resolve(false);
            };
          });
          wake = undefined;
          if (!open) break;
          if (quiet) {
            await stream.write(": keep-alive\n\n");
            continue;
          }
        }
        for (const e of queue.splice(0))
          await stream.writeSSE({ event: e.type, data: JSON.stringify(e), id: String(n++) });
      }
      stop();
    });
  });
}
