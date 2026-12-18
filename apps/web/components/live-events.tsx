"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { toast } from "sonner";
import { invalidateReviewed } from "@/lib/queries";

const SETTINGS_EVENTS = ["tokens.changed", "keys.changed", "workspace.changed", "members.changed"];

/**
 * Live updates (I.5): the API's workspace events over server-sent events, through this origin's
 * /api/events/stream. A finished review refreshes every view that shows decisions, in every open tab
 * and for every member, whichever API replica ran it (Valkey pub/sub in production).
 */
export function LiveEvents() {
  const client = useQueryClient();
  const router = useRouter();
  useEffect(() => {
    let es: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 2_000;
    const open = () => {
      es = new EventSource("/api/events/stream");
      es.addEventListener("ready", () => {
        delay = 2_000;
      });
      es.addEventListener("review.completed", (ev) => {
        const e = JSON.parse((ev as MessageEvent<string>).data) as {
          data?: { change?: string; decision?: string; target?: string };
        };
        invalidateReviewed(client, e.data?.change);
        if (e.data?.change && !window.location.pathname.includes(e.data.change))
          toast(`Review of ${e.data.change} finished: ${e.data.decision ?? "done"}`, {
            action: {
              label: "Open",
              onClick: () => router.push(`/app/changes/${e.data?.change}?target=${e.data?.target ?? ""}`),
            },
          });
      });
      es.addEventListener("release.updated", (ev) => {
        const e = JSON.parse((ev as MessageEvent<string>).data) as { data?: { id?: string } };
        if (e.data?.id) void client.invalidateQueries({ queryKey: ["release", e.data.id] });
        // The list, the inbox and the autopilot's proposal are server-rendered.
        if (window.location.pathname === "/app/releases") router.refresh();
      });
      for (const type of SETTINGS_EVENTS) es.addEventListener(type, () => router.refresh());
      es.onerror = () => {
        es?.close();
        retry = setTimeout(open, delay);
        delay = Math.min(delay * 2, 60_000);
      };
    };
    open();
    return () => {
      es?.close();
      if (retry) clearTimeout(retry);
    };
  }, [client, router]);
  return null;
}
