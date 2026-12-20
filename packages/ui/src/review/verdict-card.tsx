import { Bot, CircleSlash, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "../components/badge";
import { type Risk, RiskBadge } from "../components/indicators";
import { ErrorState, SkeletonLines } from "../components/states";
import { StatusPill } from "../components/status-pill";
import { cn } from "../lib/cn";
import {
  type Decision,
  RC_MEANING,
  type ReviewOutcome,
  type Selected,
  type Severity,
  topReasons,
} from "./model";

/** Every review panel's states (I.6): nothing yet, loading, the agent streaming, done, failed. */
export type ReviewState = "empty" | "loading" | "streaming" | "done" | "error";

export const severityTone = (s: Severity) => (s === "BLOCK" ? "block" : s === "WARN" ? "warn" : "neutral");

function Section({
  id,
  title,
  children,
  className,
}: {
  id: string;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-labelledby={id} className={cn("flex flex-col gap-1", className)}>
      <h3 id={id} className="text-sm font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

function ModelLine({ outcome }: { outcome: ReviewOutcome }) {
  const ai = outcome.ai;
  if (ai.source !== "agent")
    return (
      <p className="text-xs text-ink-subtle">
        No model answered{ai.reason ? `: ${ai.reason}` : ""}. Review took {outcome.durationMs} ms.
      </p>
    );
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 text-xs text-ink-subtle">
      <dt>Model</dt>
      <dd className="font-mono text-ink-muted">
        {ai.model} via {ai.provider} ({ai.lab})
      </dd>
      <dt>Prompt</dt>
      <dd className="font-mono text-ink-muted">
        {ai.prompt.id} v{ai.prompt.version} · {ai.prompt.hash.slice(0, 12)}
      </dd>
      <dt>Run</dt>
      <dd className="text-ink-muted">
        {ai.steps} steps · {ai.usage.calls} calls{ai.cached ? " · replayed from cache" : ""} · confidence{" "}
        {ai.confidence.toFixed(2)}
        {ai.abstained ? " (abstained)" : ""} · {(outcome.durationMs / 1000).toFixed(1)} s
      </dd>
      <dt>Cost</dt>
      <dd className="text-ink-muted">${ai.costUsd.toFixed(2)} (free models)</dd>
    </dl>
  );
}

/** The basis as a sentence: "deterministic PASS" reads "Deterministic PASS." */
const sentence = (s: string) =>
  s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? "" : "."}` : "";

/**
 * The verdict (I.4 screen 1): decision as icon, word and colour, predicted import return code, risk,
 * the three most serious reasons (each opens its evidence), the explanation and which model wrote it.
 */
export function VerdictCard({
  state,
  outcome,
  preliminary,
  failure,
  risk,
  onSelect,
  action,
  headingLevel = "h2",
}: {
  state: ReviewState;
  outcome?: ReviewOutcome | undefined;
  /** While streaming: the deterministic checks' decision, which the AI can't lower. */
  preliminary?: { decision: Decision; rc: number } | undefined;
  /** Why the review didn't run or stopped. */
  failure?: string | undefined;
  risk?: Risk | null | undefined;
  onSelect?: ((s: Selected) => void) | undefined;
  /** The control that starts a review, shown in the empty state. */
  action?: ReactNode;
  headingLevel?: "h2" | "h3";
}) {
  const Heading = headingLevel;
  const shell = (body: ReactNode, header?: ReactNode) => (
    <section
      aria-labelledby="verdict-title"
      aria-busy={state === "loading" || state === "streaming" || undefined}
      className="rounded-md border border-border bg-surface shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-3 px-5 pt-5">
        <Heading id="verdict-title" className="text-base font-semibold tracking-tight">
          Verdict
        </Heading>
        {header}
      </div>
      <div className="flex flex-col gap-4 px-5 py-4">{body}</div>
    </section>
  );

  if (state === "empty")
    return shell(
      <>
        <p className="text-sm text-ink-muted">
          No review of this change yet. A review runs the 14 deterministic checks, then the agent reads the
          change.
        </p>
        {action}
      </>,
    );
  if (state === "loading") return shell(<SkeletonLines lines={4} label="Loading the verdict" />);
  if (state === "error")
    return shell(
      <ErrorState
        title="The review didn't run"
        message={failure ? `${failure}.` : "The review could not finish. The API may be down; try again."}
      />,
    );
  if (state === "streaming" || !outcome)
    return shell(
      <>
        {preliminary ? (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <StatusPill decision={preliminary.decision} size="sm" />
            <span className="text-ink-muted">
              from the checks, predicted RC <span className="font-mono">{preliminary.rc}</span>. The agent can
              add findings, never lower this.
            </span>
          </p>
        ) : null}
        <p className="flex items-center gap-2 text-sm text-ink-muted">
          <Bot
            aria-hidden="true"
            className="size-4 animate-pulse text-accent-text motion-reduce:animate-none"
          />
          The checks run first, then the agent reads the change. The trace is live.
        </p>
      </>,
    );

  const ai = outcome.ai;
  const reasons = topReasons(outcome);
  return shell(
    <>
      {outcome.needsHuman ? (
        <div
          role="note"
          className="flex items-start gap-2 rounded-sm border border-warn bg-warn-soft px-3 py-2 text-sm text-warn"
        >
          <UserRound aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>
            <strong className="font-semibold">Needs a human.</strong>{" "}
            {ai.source === "agent"
              ? "The AI's blocking finding wasn't confirmed by the verifier from another lab. A person decides."
              : "The AI couldn't review this change. A person should read it before it ships."}
          </span>
        </div>
      ) : null}
      <p className="text-sm text-ink-muted">
        {outcome.kind === "iflow" || outcome.kind === "mta" ? (
          <>
            A release deploys {outcome.kind === "iflow" ? "the iFlow package" : "the MTA"} to the stage&apos;s
            tenant; there is no TMS import.{" "}
          </>
        ) : (
          <>
            Predicted import return code{" "}
            <span className="font-mono font-semibold text-ink">{outcome.rc}</span>:{" "}
            {RC_MEANING[outcome.rc] ?? ""}.{" "}
          </>
        )}
        {sentence(outcome.basis)}
      </p>
      {outcome.flags.length > 0 ? (
        <p className="rounded-sm border border-warn-soft bg-warn-soft px-3 py-2 text-sm text-warn">
          Text in {outcome.flags.map((f) => f.where).join(", ")} tries to instruct the reviewer. It was
          treated as data; the decision is unaffected.
        </p>
      ) : null}
      <Section id="verdict-explanation" title="Explanation">
        {ai.source === "agent" ? (
          <p className="text-sm">{ai.answer.summary}</p>
        ) : (
          <>
            <Badge tone="outline" className="self-start">
              <CircleSlash aria-hidden="true" />
              {ai.banner}
            </Badge>
            <p className="text-sm">{ai.summary}</p>
          </>
        )}
      </Section>
      {reasons.length > 0 ? (
        <Section id="verdict-reasons" title="Top reasons">
          <ul className="flex flex-col gap-1">
            {reasons.map((r) => (
              <li key={`${r.sel.kind}-${r.sel.index}`}>
                <button
                  type="button"
                  onClick={() => onSelect?.(r.sel)}
                  className="flex w-full items-start gap-2 rounded-sm px-1 py-0.5 text-left text-sm hover:bg-surface-muted"
                >
                  <Badge tone={severityTone(r.severity)}>{r.severity}</Badge>
                  <span>{r.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <ModelLine outcome={outcome} />
    </>,
    <>
      <StatusPill decision={outcome.decision} needsHuman={outcome.needsHuman} variant="solid" />
      <RiskBadge risk={risk} />
    </>,
  );
}
