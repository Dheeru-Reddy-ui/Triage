import { CircleDashed } from "lucide-react";
import { SkeletonLines } from "../components/states";
import { cn } from "../lib/cn";
import type { TraceItem } from "./model";
import type { ReviewState } from "./verdict-card";

const TONE: Record<string, string> = {
  pass: "border-pass",
  warn: "border-warn",
  block: "border-block",
  accent: "border-accent",
  neutral: "border-border",
};

/** The agent's live trace: each check, model step and tool call as it happens (I.4 screen 1). */
export function TraceFeed({
  items,
  state,
  headingLevel = "h2",
}: {
  items: TraceItem[];
  state: ReviewState;
  headingLevel?: "h2" | "h3";
}) {
  const Heading = headingLevel;
  const status =
    state === "streaming"
      ? "streaming…"
      : state === "error"
        ? "stopped"
        : state === "done"
          ? `${items.length} event${items.length === 1 ? "" : "s"}`
          : "";
  return (
    <section
      aria-labelledby="trace-title"
      aria-busy={state === "streaming" || state === "loading" || undefined}
      className="rounded-md border border-border bg-surface shadow-sm"
    >
      <div className="flex items-center justify-between gap-2 px-5 pt-5">
        <Heading id="trace-title" className="text-base font-semibold tracking-tight">
          Live trace
        </Heading>
        <span className="flex items-center gap-1.5 text-xs text-ink-subtle">
          {state === "streaming" ? (
            <span
              aria-hidden="true"
              className="size-2 animate-pulse rounded-full bg-accent motion-reduce:animate-none"
            />
          ) : null}
          {status}
        </span>
      </div>
      <div className="px-5 py-4">
        {state === "loading" ? (
          <SkeletonLines lines={4} label="Loading the trace" />
        ) : items.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-ink-muted">
            <CircleDashed aria-hidden="true" className="size-4" />
            {state === "empty"
              ? "The trace appears here while a review runs."
              : "Waiting for the first event…"}
          </p>
        ) : (
          <ol className="flex flex-col gap-2" aria-live="polite" aria-relevant="additions">
            {items.map((t) => (
              <li key={t.key} className={cn("animate-reveal border-l-2 pl-3", TONE[t.tone ?? "neutral"])}>
                <p className="text-sm font-medium">{t.title}</p>
                {t.detail ? <p className="text-xs break-words text-ink-subtle">{t.detail}</p> : null}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
