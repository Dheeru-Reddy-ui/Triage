"use client";

import { useMemo } from "react";
import { Badge } from "../components/badge";
import { cn } from "../lib/cn";
import {
  type DiffLine,
  markers,
  type ReviewOutcome,
  type Selected,
  type Severity,
  sameSelection,
  visibleLines,
} from "./model";
import { severityTone } from "./verdict-card";

const dot = (s: Severity) =>
  s === "BLOCK" ? "bg-block-solid" : s === "WARN" ? "bg-warn-solid" : "bg-ink-subtle";

/** Every finding, deterministic and AI; each opens its evidence. */
export function FindingList({
  outcome,
  selected,
  onSelect,
  headingLevel = "h2",
}: {
  outcome: ReviewOutcome;
  selected?: Selected | undefined;
  onSelect: (s: Selected) => void;
  headingLevel?: "h2" | "h3";
}) {
  const Heading = headingLevel;
  const ai = outcome.ai.source === "agent" ? outcome.ai : undefined;
  const item = (sel: Selected, severity: Severity, title: string, where: string, body: string) => (
    <li key={`${sel.kind}-${sel.index}`}>
      <button
        type="button"
        onClick={() => onSelect(sel)}
        aria-pressed={sameSelection(selected, sel)}
        className="flex w-full flex-col gap-0.5 rounded-sm px-2 py-1.5 text-left hover:bg-surface-muted aria-pressed:bg-accent-soft"
      >
        <span className="flex items-center gap-2 text-sm font-medium">
          <Badge tone={severityTone(severity)}>{severity}</Badge>
          {title}
        </span>
        {where ? <span className="font-mono text-xs text-ink-subtle">{where}</span> : null}
        <span className="text-xs text-ink-muted">{body}</span>
      </button>
    </li>
  );
  return (
    <section
      aria-labelledby="findings-title"
      className="rounded-md border border-border bg-surface shadow-sm"
    >
      <div className="px-5 pt-5">
        <Heading id="findings-title" className="text-base font-semibold tracking-tight">
          Findings
        </Heading>
      </div>
      <div className="flex flex-col gap-4 px-5 py-4">
        <div>
          <h3 className="mb-1 text-xs font-semibold tracking-wide text-ink-subtle uppercase">
            Deterministic checks ({outcome.gate.findings.length})
          </h3>
          {outcome.gate.findings.length ? (
            <ul className="flex flex-col">
              {outcome.gate.findings.map((f, i) =>
                item(
                  { kind: "gate", index: i },
                  f.severity,
                  f.check,
                  f.object ? `${f.object}${f.line ? `:${f.line}` : ""}` : "",
                  f.message,
                ),
              )}
            </ul>
          ) : (
            <p className="text-xs text-ink-subtle">Every check passed.</p>
          )}
        </div>
        <div>
          <h3 className="mb-1 text-xs font-semibold tracking-wide text-ink-subtle uppercase">
            AI review ({ai ? ai.findings.length : "unavailable"})
          </h3>
          {ai ? (
            <>
              <ul className="flex flex-col">
                {ai.findings.map((f, i) =>
                  item({ kind: "ai", index: i }, f.severity, f.category, f.citations.join(", "), f.message),
                )}
              </ul>
              {ai.droppedClaims > 0 ? (
                <p className="mt-1 text-xs text-ink-subtle">
                  {ai.droppedClaims} claim(s) dropped: no citation held when the validator re-read it.
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-ink-subtle">The deterministic checks decided alone.</p>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * One object's diff with findings in the gutter (I.4): a dot per finding on its line, which opens the
 * evidence. Long diffs fold unchanged stretches.
 */
export function DiffWithFindings({
  outcome,
  diff,
  onSelect,
  actions,
  headingLevel = "h2",
}: {
  outcome: ReviewOutcome;
  diff: ReviewOutcome["diffs"][number];
  onSelect: (s: Selected) => void;
  /** Controls next to the title, such as opening the editor view. */
  actions?: React.ReactNode;
  headingLevel?: "h2" | "h3";
}) {
  const Heading = headingLevel;
  const marks = useMemo(() => markers(outcome, diff.object), [outcome, diff.object]);
  const rows = visibleLines(diff.lines, marks);
  const added = diff.lines.filter((l) => l.op === "+").length;
  const removed = diff.lines.filter((l) => l.op === "-").length;
  const titleId = `diff-${diff.object.replace(/[^A-Za-z0-9]/g, "-")}`;
  return (
    <section aria-labelledby={titleId} className="rounded-md border border-border bg-surface shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-5">
        <Heading id={titleId} className="font-mono text-sm font-semibold">
          {diff.object}
        </Heading>
        <span className="flex items-center gap-3 text-xs text-ink-subtle">
          {diff.before === undefined ? "new" : `v${diff.before}`} → v{diff.after} · +{added} −{removed}
          {actions}
        </span>
      </div>
      <div className="overflow-x-auto px-0 py-4 pb-2">
        <table className="w-full border-collapse font-mono text-xs leading-6">
          <caption className="sr-only">
            Changes to {diff.object}: {added} lines added, {removed} removed. Dots in the first column mark
            findings.
          </caption>
          <tbody>
            {rows.map((row, i) =>
              row === "gap" ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: gaps have no identity of their own
                <tr key={`gap-${i}`}>
                  <td colSpan={4} className="bg-surface-muted px-3 text-ink-subtle">
                    ⋯
                  </td>
                </tr>
              ) : (
                <DiffRow
                  key={`${row.op}${row.oldLine ?? ""}-${row.newLine ?? ""}`}
                  row={row}
                  marks={marks}
                  onSelect={onSelect}
                />
              ),
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function DiffRow({
  row,
  marks,
  onSelect,
}: {
  row: DiffLine;
  marks: Map<number, Array<{ id: string; severity: Severity }>>;
  onSelect: (s: Selected) => void;
}) {
  const here = row.newLine ? marks.get(row.newLine) : undefined;
  return (
    <tr
      id={row.newLine ? `line-${row.newLine}` : undefined}
      className={cn(row.op === "+" && "bg-pass-soft", row.op === "-" && "bg-block-soft")}
    >
      <td className="w-8 px-1 text-center align-top whitespace-nowrap">
        {here?.map((m) => {
          const [kind, index] = m.id.split("-");
          return (
            // A 24 px target around a 10 px dot (WCAG 2.2 target size).
            <button
              key={m.id}
              type="button"
              aria-label={`${m.severity} finding on line ${row.newLine}`}
              onClick={() => onSelect({ kind: kind as "gate" | "ai", index: Number(index) })}
              className="inline-flex size-6 items-center justify-center rounded-sm align-top hover:bg-surface-muted"
            >
              <span aria-hidden="true" className={cn("size-2.5 rounded-full", dot(m.severity))} />
            </button>
          );
        })}
      </td>
      <td className="w-10 pr-2 text-right align-top text-ink-subtle select-none">{row.oldLine ?? ""}</td>
      <td className="w-10 pr-2 text-right align-top text-ink-subtle select-none">{row.newLine ?? ""}</td>
      <td className="pr-4 whitespace-pre">
        <span className="select-none text-ink-subtle">{row.op === " " ? " " : row.op} </span>
        <span className="sr-only">{row.op === "+" ? "added: " : row.op === "-" ? "removed: " : ""}</span>
        {row.text}
        {row.hints ? (
          <span className="ml-3 font-sans text-xs text-accent-text">{row.hints.join(", ")}</span>
        ) : null}
      </td>
    </tr>
  );
}
