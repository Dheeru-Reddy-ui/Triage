import { Badge, StatusPill } from "@triage/ui";
import { Clock } from "lucide-react";
import Link from "next/link";
import { KIND_WORDS, memberHref } from "@/lib/ids";
import type { BusinessChange } from "@/lib/types";

/**
 * One business change (P11, M3): the transports, iFlow packages and MTAs of one ticket, each with its
 * decision for the stage, and whether the whole can go. `current` marks the change on screen.
 */
export function BusinessChangeCard({
  bc,
  current,
  headingLevel = "h3",
}: {
  bc: BusinessChange;
  current?: string | undefined;
  headingLevel?: "h2" | "h3";
}) {
  const H = headingLevel;
  const titleId = `bc-${bc.id}-title`;
  const waiting = bc.members.filter((m) => m.kind === "transport" && !m.decision).length;
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <H id={titleId} className="text-sm font-semibold">
          <span className="font-mono">{bc.id}</span>
          <span className="font-normal text-ink-muted"> · {bc.title}</span>
        </H>
        {bc.decision ? (
          <StatusPill decision={bc.decision} size="sm" />
        ) : (
          <Badge tone="neutral">
            <Clock aria-hidden="true" className="size-3.5" />
            Waiting for {waiting === 1 ? "a review" : `${waiting} reviews`}
          </Badge>
        )}
      </div>
      <p className="text-xs text-ink-muted">
        {bc.ready
          ? `Ready for ${bc.target}: nothing in it blocks.`
          : bc.decision === "BLOCK"
            ? `Not ready for ${bc.target}: ${bc.members.filter((m) => m.decision === "BLOCK").length} of ${bc.members.length} block.`
            : `Not ready for ${bc.target} until every transport in it is reviewed for ${bc.target}.`}
      </p>
      <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
        {bc.members.map((m) => (
          <li key={m.change} className="flex flex-col gap-1 px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-xs text-ink-subtle">{KIND_WORDS[m.kind]}</span>
                {m.change === current ? (
                  <span className="font-mono text-xs font-semibold">
                    {m.change} <span className="font-sans font-normal text-ink-subtle">(this change)</span>
                  </span>
                ) : (
                  <Link
                    href={memberHref(m, bc.target)}
                    className="font-mono text-xs font-medium text-accent-text hover:underline"
                  >
                    {m.change}
                  </Link>
                )}
                {m.item.kind !== "transport" ? (
                  <span className="font-mono text-xs text-ink-muted">
                    {m.item.ref === m.change
                      ? m.item.version
                        ? `version ${m.item.version}`
                        : ""
                      : `${m.item.ref}${m.item.version ? ` ${m.item.version}` : ""}`}
                  </span>
                ) : null}
              </span>
              {m.decision ? (
                <StatusPill decision={m.decision} size="sm" />
              ) : (
                <span className="text-xs text-ink-subtle">Not reviewed for {bc.target}</span>
              )}
            </div>
            <span className="text-xs text-ink-muted">{m.description}</span>
            {m.blockers.length > 0 ? (
              <ul className="flex flex-col gap-0.5">
                {m.blockers.slice(0, 4).map((b) => (
                  <li key={b} className="text-xs text-block">
                    {b}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
