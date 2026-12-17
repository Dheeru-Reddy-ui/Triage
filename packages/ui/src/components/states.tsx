"use client";

import { AlertTriangle, Inbox, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { Button } from "./button";
import { CardContent, CardHeader, CardTitle } from "./card";

/**
 * The states every panel has (I.5, I.6): a skeleton while loading, an empty state that says what
 * would fill it, an error that says what failed, and a boundary so one failing panel never blanks
 * the page.
 */

export function Skeleton({ className, label = "Loading" }: { className?: string; label?: string }) {
  return (
    <span
      role="status"
      aria-label={label}
      className={cn("block animate-pulse rounded-sm bg-surface-muted motion-reduce:animate-none", className)}
    />
  );
}

/** Lines of skeleton text, for a panel whose content hasn't arrived. */
export function SkeletonLines({ lines = 3, label = "Loading" }: { lines?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-2">
      {Array.from({ length: lines }, (_, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholder lines have no identity
          key={i}
          className={cn(
            "block h-3.5 animate-pulse rounded-sm bg-surface-muted motion-reduce:animate-none",
            i === lines - 1 ? "w-2/3" : "w-full",
          )}
        />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
  icon,
  className,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-start gap-2 py-2 text-sm", className)}>
      <span className="flex items-center gap-2 font-medium text-ink">
        {icon ?? <Inbox aria-hidden="true" className="size-4 text-ink-subtle" />}
        {title}
      </span>
      {children ? <div className="text-ink-muted">{children}</div> : null}
      {action}
    </div>
  );
}

export function ErrorState({
  title = "This panel couldn't load",
  message,
  onRetry,
}: {
  title?: string;
  message?: string | undefined;
  onRetry?: (() => void) | undefined;
}) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 text-sm">
      <span className="flex items-center gap-2 font-medium text-block">
        <AlertTriangle aria-hidden="true" className="size-4" />
        {title}
      </span>
      {message ? <p className="text-ink-muted">{message}</p> : null}
      {onRetry ? (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          <RotateCcw aria-hidden="true" />
          Try again
        </Button>
      ) : null}
    </div>
  );
}

interface BoundaryProps {
  children: ReactNode;
  title?: string;
  onError?: (error: Error, info: ErrorInfo) => void;
}

/** Catches a render error in one panel and shows it there, with a retry, instead of blanking the page. */
export class PanelBoundary extends Component<BoundaryProps, { error?: Error | undefined }> {
  override state: { error?: Error | undefined } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info);
  }

  override render() {
    if (this.state.error)
      return (
        <ErrorState
          title={this.props.title ? `${this.props.title} couldn't be shown` : undefined}
          message={this.state.error.message}
          onRetry={() => this.setState({ error: undefined })}
        />
      );
    return this.props.children;
  }
}

/** A titled card (a named region) with its own error boundary. */
export function Panel({
  title,
  actions,
  children,
  className,
  contentClassName,
  headingLevel = "h2",
  id,
  busy,
}: {
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  headingLevel?: "h2" | "h3";
  id: string;
  busy?: boolean;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      aria-busy={busy || undefined}
      className={cn("rounded-md border border-border bg-surface text-ink shadow-sm", className)}
    >
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle as={headingLevel} id={`${id}-title`}>
          {title}
        </CardTitle>
        {actions}
      </CardHeader>
      <CardContent className={contentClassName}>
        <PanelBoundary title={typeof title === "string" ? title : undefined}>{children}</PanelBoundary>
      </CardContent>
    </section>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-border bg-surface-muted px-1 font-mono text-[11px] text-ink-muted",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
