import { BadgeCheck, Clock, Fingerprint, Gauge, Leaf, ShieldAlert, ShieldQuestion } from "lucide-react";
import { cn } from "../lib/cn";
import { Badge } from "./badge";

/**
 * TRiage's indicators (I.5): risk with its interval, the clean-core level, a quota meter and an
 * approval's signature. Each says its state in words as well as colour.
 */

export interface Risk {
  /** Probability the change causes an incident, 0–1. */
  p: number;
  lower: number;
  upper: number;
}

/** Risk with its interval. Without a score (the risk model arrives in P14) it says so. */
export function RiskBadge({ risk, className }: { risk?: Risk | null | undefined; className?: string }) {
  if (!risk)
    return (
      <Badge tone="outline" className={className} title="The risk model scores changes from phase P14">
        <ShieldQuestion aria-hidden="true" />
        Risk not scored
      </Badge>
    );
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const tone = risk.p >= 0.5 ? "block" : risk.p >= 0.2 ? "warn" : "pass";
  const word = risk.p >= 0.5 ? "High" : risk.p >= 0.2 ? "Medium" : "Low";
  // A span can't carry a label of its own, so the badge says the full sentence as hidden text.
  return (
    <Badge tone={tone} className={className}>
      <ShieldAlert aria-hidden="true" />
      <span aria-hidden="true">
        {word} risk {pct(risk.p)}{" "}
        <span className="font-normal">
          ({pct(risk.lower)}–{pct(risk.upper)})
        </span>
      </span>
      <span className="sr-only">
        {word} risk: {pct(risk.p)}, likely between {pct(risk.lower)} and {pct(risk.upper)}
      </span>
    </Badge>
  );
}

export type CleanCoreLevel = "A" | "B" | "C" | "D";

const LEVEL: Record<CleanCoreLevel, { tone: "pass" | "warn" | "block" | "accent"; words: string }> = {
  A: { tone: "pass", words: "released APIs only" },
  B: { tone: "accent", words: "classic APIs" },
  C: { tone: "warn", words: "internal SAP objects" },
  D: { tone: "block", words: "objects not to use, or writes to SAP tables" },
};

/** What each level means, in words (ATC's clean-core levels). */
export const CLEAN_CORE_WORDS: Record<CleanCoreLevel, string> = {
  A: LEVEL.A.words,
  B: LEVEL.B.words,
  C: LEVEL.C.words,
  D: LEVEL.D.words,
};

/**
 * The clean-core level A–D (P10). `compact` shows the letter alone (a table cell), still named in
 * full for assistive tech. Without a level it says the change isn't rated, and `note` says why.
 */
export function CleanCoreBadge({
  level,
  compact,
  note,
  className,
}: {
  level?: CleanCoreLevel | null | undefined;
  compact?: boolean | undefined;
  note?: string | undefined;
  className?: string;
}) {
  if (!level)
    return (
      <Badge tone="outline" className={className} title={note ?? "Not rated yet"}>
        <Leaf aria-hidden="true" />
        <span aria-hidden="true">{compact ? "–" : "Not rated"}</span>
        <span className="sr-only">Clean core not rated{note ? `: ${note}` : ""}</span>
      </Badge>
    );
  const l = LEVEL[level];
  return (
    <Badge tone={l.tone} className={className} title={`Clean core level ${level}: ${l.words}`}>
      <Leaf aria-hidden="true" />
      <span aria-hidden="true">{compact ? level : `Clean core ${level}`}</span>
      <span className="sr-only">
        Clean core level {level}: {l.words}
      </span>
    </Badge>
  );
}

/** Used against a limit, as a meter with words: "14 of 20 used, resets at 00:00 UTC". */
export function QuotaMeter({
  label,
  used,
  limit,
  note,
  className,
}: {
  label: string;
  used: number;
  /** Undefined: no limit. */
  limit?: number | undefined;
  note?: string | undefined;
  className?: string;
}) {
  const share = limit ? Math.min(1, used / limit) : 0;
  const tone = !limit
    ? "bg-accent"
    : share >= 1
      ? "bg-block-solid"
      : share >= 0.8
        ? "bg-warn-solid"
        : "bg-pass-solid";
  const words = limit ? `${used} of ${limit} used` : `${used} used, no limit`;
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="flex items-center gap-1.5 font-medium">
          <Gauge aria-hidden="true" className="size-4 text-ink-subtle" />
          {label}
        </span>
        <span className="text-ink-muted tabular-nums">{words}</span>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a native <meter> can't be styled the same way across browsers */}
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit ?? used}
        aria-valuenow={used}
        aria-valuetext={words}
        className="h-2 w-full overflow-hidden rounded-full bg-surface-muted"
      >
        <div
          className={cn("h-full rounded-full transition-[width] motion-reduce:transition-none", tone)}
          style={{ width: `${limit ? share * 100 : 100}%` }}
        />
      </div>
      {note ? <p className="text-xs text-ink-subtle">{note}</p> : null}
    </div>
  );
}

export interface Signature {
  signer: string;
  role: string;
  /** How it was given: a passkey assertion, a Slack or Teams button, an email link, in the app or a signed link. */
  method: "passkey" | "slack" | "teams" | "email" | "app" | "link";
  at?: string | undefined;
  /** SHA-256 of the release manifest the signature covers. */
  manifestHash?: string | undefined;
  /** undefined: not checked yet. */
  verified?: boolean | undefined;
}

const METHOD = {
  passkey: "passkey",
  slack: "Slack",
  teams: "Teams",
  email: "email link",
  app: "in the app",
  link: "signed link",
} as const;

/** One approval: who, as what, how, and whether the signature over the manifest verified. */
export function ApprovalSignature({
  signature,
  state,
  className,
}: {
  signature: Signature;
  /** rejected: the signer said no. */
  state: "pending" | "signed" | "failed" | "rejected";
  className?: string;
}) {
  const s = signature;
  return (
    <div className={cn("flex items-start gap-3 rounded-sm border border-border p-3", className)}>
      {state === "pending" ? (
        <Clock aria-hidden="true" className="mt-0.5 size-4 text-ink-subtle" />
      ) : state === "failed" || state === "rejected" ? (
        <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 text-block" />
      ) : s.method === "passkey" ? (
        <Fingerprint aria-hidden="true" className="mt-0.5 size-4 text-pass" />
      ) : (
        <BadgeCheck aria-hidden="true" className="mt-0.5 size-4 text-pass" />
      )}
      <div className="flex min-w-0 flex-col gap-0.5 text-sm">
        <span className="font-medium">
          {s.signer} <span className="font-normal text-ink-muted">· {s.role}</span>
        </span>
        <span className="text-xs text-ink-muted">
          {state === "pending"
            ? `Waiting for approval ${s.method === "app" ? "" : "by "}${METHOD[s.method]}`
            : state === "failed"
              ? "The signature did not verify against the manifest"
              : `${state === "rejected" ? "Rejected" : "Approved"} ${s.method === "app" ? "" : "by "}${METHOD[s.method]}${s.at ? ` at ${s.at}` : ""}${s.verified ? ", signature verified" : ""}`}
        </span>
        {s.manifestHash ? (
          <span className="truncate font-mono text-xs text-ink-subtle" title={s.manifestHash}>
            manifest {s.manifestHash.slice(0, 16)}…
          </span>
        ) : null}
      </div>
    </div>
  );
}
