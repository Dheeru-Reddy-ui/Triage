"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { Backdrop } from "../components/backdrop";
import { Badge } from "../components/badge";
import { cn } from "../lib/cn";
import { useReturnFocus } from "../lib/return-focus";
import {
  type AiFinding,
  CITATION,
  CITATION_PROBLEM,
  codeAround,
  type DiffLine,
  type GateFinding,
  type ReviewOutcome,
  type Selected,
} from "./model";

function Code({ lines, from, to }: { lines: DiffLine[]; from: number; to: number }) {
  if (lines.length === 0) return null;
  return (
    // A long line scrolls sideways, so the block takes focus and arrow keys scroll it (WCAG 2.1.1).
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region has to be reachable by keyboard
      tabIndex={0}
      aria-label={`Code, lines ${lines[0]?.newLine ?? from} to ${lines.at(-1)?.newLine ?? to}`}
      className="overflow-x-auto rounded-sm bg-surface-muted p-2"
    >
      <pre className="font-mono text-xs leading-5">
        {lines.map((l) => {
          const hit = (l.newLine ?? 0) >= from && (l.newLine ?? 0) <= to;
          return (
            <div key={l.newLine} className={cn(hit && "bg-accent-soft font-semibold")}>
              <span className="mr-3 inline-block w-8 text-right text-ink-subtle select-none">
                {l.newLine}
              </span>
              {hit ? <span className="sr-only">cited line: </span> : null}
              {l.text}
            </div>
          );
        })}
      </pre>
    </section>
  );
}

function evidence(outcome: ReviewOutcome, selected: Selected): { title: string; body: React.ReactNode } {
  if (selected.kind === "gate") {
    const f = outcome.gate.findings[selected.index] as GateFinding | undefined;
    if (!f) return { title: "Finding", body: null };
    return {
      title: `${f.check}${f.rule ? ` · ${f.rule}` : ""}`,
      body: (
        <>
          <p className="text-sm">{f.message}</p>
          <p className="text-xs text-ink-subtle">
            Deterministic check, policy v1{f.ref ? ` · see ${f.ref}` : ""}. Rules decide: nothing can lower
            this.
          </p>
          {f.line ? <Code lines={codeAround(outcome, f.object, f.line)} from={f.line} to={f.line} /> : null}
        </>
      ),
    };
  }
  const ai = outcome.ai.source === "agent" ? outcome.ai : undefined;
  const f = ai?.findings[selected.index] as AiFinding | undefined;
  if (!f) return { title: "AI finding", body: null };
  const check = outcome.verification?.checks.find((c) => c.claim === f.message);
  return {
    title: `${f.category} · AI finding`,
    body: (
      <>
        <p className="text-sm">{f.message}</p>
        <ul className="flex flex-col gap-3">
          {f.verdicts.map((v) => {
            const m = CITATION.exec(v.citation);
            const from = Number(m?.[2] ?? 0);
            const to = Number(m?.[3] ?? m?.[2] ?? 0);
            return (
              <li key={v.citation} className="flex flex-col gap-1">
                <span className="flex items-center gap-2">
                  <span className="font-mono text-xs">{v.citation}</span>
                  <Badge tone={v.ok ? "pass" : "block"}>
                    {v.ok ? "re-read: holds" : `dropped: ${CITATION_PROBLEM[v.problem ?? ""] ?? v.problem}`}
                  </Badge>
                </span>
                {m ? (
                  <Code lines={codeAround(outcome, m[1]?.toUpperCase(), from, to)} from={from} to={to} />
                ) : null}
              </li>
            );
          })}
        </ul>
        {check ? (
          <p className="text-xs text-ink-muted">
            Verifier {check.model} ({check.lab}): {check.agrees ? "agrees" : "disagrees"}. {check.reason}
          </p>
        ) : null}
      </>
    ),
  };
}

/**
 * The evidence behind one finding (I.1: every AI claim is one click from its evidence): the rule or
 * the citations, each re-read by the validator, with the cited lines. A modal side sheet: focus stays
 * inside, Escape closes it and focus returns to the finding.
 */
export function EvidenceDrawer({
  outcome,
  selected,
  onClose,
}: {
  outcome: ReviewOutcome;
  selected: Selected | undefined;
  onClose: () => void;
}) {
  const content = selected ? evidence(outcome, selected) : undefined;
  const focus = useReturnFocus();
  return (
    <Dialog.Root open={Boolean(selected)} onOpenChange={(open) => (open ? undefined : onClose())}>
      <Dialog.Portal>
        <Backdrop className="z-30 bg-black/20 motion-safe:animate-reveal" />
        <Dialog.Content
          className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col gap-3 overflow-y-auto border-l border-border bg-surface p-5 shadow-md focus:outline-none motion-safe:animate-reveal"
          aria-describedby={undefined}
          {...focus}
        >
          <div className="flex items-center justify-between gap-2">
            <Dialog.Title className="text-base font-semibold">{content?.title ?? "Evidence"}</Dialog.Title>
            <Dialog.Close
              className="inline-flex size-8 items-center justify-center rounded-sm text-ink-muted hover:bg-surface-muted hover:text-ink"
              aria-label="Close evidence"
            >
              <X aria-hidden="true" className="size-4" />
            </Dialog.Close>
          </div>
          {content?.body}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
