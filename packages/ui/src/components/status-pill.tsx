import { CircleCheck, OctagonX, TriangleAlert, UserRound } from "lucide-react";
import { cn } from "../lib/cn";

export type Decision = "PASS" | "WARN" | "BLOCK";

const LOOK = {
  PASS: {
    word: "Pass",
    Icon: CircleCheck,
    soft: "bg-pass-soft text-pass",
    solid: "bg-pass-solid text-pass-contrast",
  },
  WARN: {
    word: "Warn",
    Icon: TriangleAlert,
    soft: "bg-warn-soft text-warn",
    solid: "bg-warn-solid text-warn-contrast",
  },
  BLOCK: {
    word: "Block",
    Icon: OctagonX,
    soft: "bg-block-soft text-block",
    solid: "bg-block-solid text-block-contrast",
  },
} as const;

export interface StatusPillProps {
  decision: Decision;
  /** The decision needs a person: an unconfirmed AI block, or the AI was unavailable. */
  needsHuman?: boolean;
  variant?: "soft" | "solid";
  size?: "sm" | "md";
  className?: string;
}

/** A gate decision shown as icon, word and colour together, so colour is never the only signal. */
export function StatusPill({
  decision,
  needsHuman = false,
  variant = "soft",
  size = "md",
  className,
}: StatusPillProps) {
  const look = LOOK[decision];
  const label = needsHuman ? `${look.word}, needs a human` : look.word;
  return (
    <span
      role="status"
      aria-label={`Decision: ${label}`}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full font-semibold whitespace-nowrap",
        size === "sm" ? "h-6 px-2 text-xs [&_svg]:size-3.5" : "h-7 px-2.5 text-sm [&_svg]:size-4",
        look[variant],
        className,
      )}
    >
      <look.Icon aria-hidden="true" strokeWidth={2.25} />
      <span>{look.word}</span>
      {needsHuman ? (
        <>
          <span aria-hidden="true" className="opacity-60">
            ·
          </span>
          <UserRound aria-hidden="true" strokeWidth={2.25} />
          <span>needs a human</span>
        </>
      ) : null}
    </span>
  );
}
