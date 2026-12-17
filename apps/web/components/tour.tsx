"use client";

import { Button } from "@triage/ui";
import { X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { HERO } from "@/lib/nav";

export const startTour = () => window.dispatchEvent(new Event("triage-tour"));

interface Step {
  /** `[data-tour]` of the element the step points at; a step whose element isn't on the page is skipped. */
  anchor: string;
  title: string;
  body: string;
}

const STEPS: Step[] = [
  {
    anchor: "readiness",
    title: "What's waiting for production",
    body: "Changes released but not yet in production, which already passed QA, and what the last reviews decided. The list starts with what blocks.",
  },
  {
    anchor: "delivery",
    title: "Delivery, measured from imports",
    body: "Deployments, lead time and failed imports come from the import history of each system, not from a form someone fills in.",
  },
  {
    anchor: "nav-changes",
    title: "Every change, with its decision",
    body: "Filter thousands of transports, save a view, and open one to review it against the system it is about to land in.",
  },
  {
    anchor: "persona",
    title: "Play every role",
    body: "The demo lets you act as each person in the release story: the developer, the release manager, the CAB approver, QA, the auditor and the admin.",
  },
  {
    anchor: "palette",
    title: "Jump anywhere",
    body: "Press Ctrl K (⌘ K on a Mac) to find a change or a screen, and ? for every keyboard shortcut.",
  },
];

const DONE_KEY = "triage-tour-done";

/**
 * The onboarding tour (I.4): a few non-blocking steps that point at parts of the screen. Starts from
 * the role picker (?tour=1), the palette or the shortcut help; never on its own, so it can't get in
 * the way of someone who came to work.
 */
export function Tour() {
  const router = useRouter();
  const params = useSearchParams();
  const titleId = useId();
  const [steps, setSteps] = useState<Step[]>();
  const [at, setAt] = useState(0);
  const card = useRef<HTMLDivElement>(null);

  const begin = useCallback(() => {
    const present = STEPS.filter((s) => document.querySelector(`[data-tour="${s.anchor}"]`));
    if (present.length === 0) return;
    setSteps(present);
    setAt(0);
  }, []);

  const end = useCallback(() => {
    document.querySelector("[data-tour-active]")?.removeAttribute("data-tour-active");
    setSteps(undefined);
    try {
      localStorage.setItem(DONE_KEY, "1");
    } catch {}
  }, []);

  useEffect(() => {
    window.addEventListener("triage-tour", begin);
    return () => window.removeEventListener("triage-tour", begin);
  }, [begin]);

  useEffect(() => {
    if (params.get("tour") === "1") {
      // Let the page render its anchors first.
      const t = window.setTimeout(begin, 300);
      return () => window.clearTimeout(t);
    }
  }, [params, begin]);

  const step = steps?.[at];
  useEffect(() => {
    document.querySelector("[data-tour-active]")?.removeAttribute("data-tour-active");
    if (!step) return;
    const el = document.querySelector<HTMLElement>(`[data-tour="${step.anchor}"]`);
    el?.setAttribute("data-tour-active", "");
    // To the top of the view: the card sits at the bottom.
    el?.scrollIntoView({ block: "start", behavior: "smooth" });
    card.current?.focus();
  }, [step]);

  useEffect(() => {
    if (!steps) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") end();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [steps, end]);

  if (!steps || !step) return null;
  const last = at === steps.length - 1;
  return (
    <div
      ref={card}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed right-4 bottom-4 z-30 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 rounded-lg border border-border bg-surface p-4 shadow-md focus:outline-none"
    >
      <div className="flex items-start justify-between gap-2">
        <p id={titleId} className="text-sm font-semibold">
          {step.title}
        </p>
        <button
          type="button"
          onClick={end}
          aria-label="End the tour"
          className="-mt-1 -mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-ink-muted hover:bg-surface-muted"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>
      <p className="text-sm text-ink-muted">{step.body}</p>
      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="text-xs text-ink-subtle">
          {at + 1} of {steps.length}
        </span>
        <div className="flex gap-2">
          {at > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => setAt(at - 1)}>
              Back
            </Button>
          ) : null}
          {last ? (
            <Button
              size="sm"
              onClick={() => {
                end();
                router.push(`/app/changes/${HERO.change}?target=${HERO.target}`);
              }}
            >
              Open the hero change
            </Button>
          ) : (
            <Button size="sm" onClick={() => setAt(at + 1)}>
              Next
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
