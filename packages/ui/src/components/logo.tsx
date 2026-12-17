import { cn } from "../lib/cn";

/**
 * The mark: a gate with a check in it. Plain geometry so it renders the same in code and in Canva. With
 * an empty title it is decoration (the name is written next to it) and hidden from screen readers.
 */
export function LogoMark({ className, title = "TRiage" }: { className?: string; title?: string }) {
  const named = title ? { role: "img", "aria-label": title } : { "aria-hidden": true };
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: named by role="img" and aria-label, or hidden when untitled
    <svg viewBox="0 0 32 32" fill="none" {...named} className={cn("size-8 shrink-0", className)}>
      <rect width="32" height="32" rx="8" className="fill-accent" />
      <path
        d="M6.5 9.5h19M9.5 9.5v15M22.5 9.5v15"
        className="stroke-accent-contrast"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="m12.5 17.5 2.75 2.75 4.75-5.5"
        className="stroke-accent-contrast"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark className="size-6" title="" />
      <span className="text-base font-semibold tracking-tight text-ink">TRiage</span>
    </span>
  );
}
