"use client";

import { Badge, cn, Kbd, Logo } from "@triage/ui";
import { Keyboard, Search } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { PersonaSwitcher, SignOut, WorkspaceSwitcher } from "@/components/app-controls";
import type { Persona, Workspace } from "@/lib/me";
import { isActive, NAV } from "@/lib/nav";
import { openPalette, openShortcuts } from "./shortcuts";
import { ThemeToggle } from "./theme-toggle";

export interface ShellProps {
  children: ReactNode;
  workspace: Workspace;
  workspaces: Workspace[];
  userName: string;
  anonymous: boolean;
  personas: Persona[];
  persona?: Persona | undefined;
  hoursLeft: number | null;
}

const ICON_BUTTON =
  "inline-flex size-8 items-center justify-center rounded-md text-ink-muted hover:bg-surface-muted hover:text-ink";

/** The signed-in app's frame: sidebar navigation, the workspace and user, and the demo's persona bar. */
export function AppShell(p: ShellProps) {
  const pathname = usePathname();
  const nav = (where: "side" | "top") =>
    NAV.map((n) => {
      const active = isActive(pathname, n.href);
      return (
        <Link
          key={n.href}
          href={n.href}
          aria-current={active ? "page" : undefined}
          data-tour={n.href === "/app/changes" && where === "side" ? "nav-changes" : undefined}
          className={cn(
            "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm whitespace-nowrap",
            active
              ? "bg-accent-soft font-medium text-accent-text"
              : "text-ink-muted hover:bg-surface-muted hover:text-ink",
          )}
        >
          <n.icon aria-hidden="true" className="size-4" />
          {n.label}
        </Link>
      );
    });

  return (
    <div className="flex min-h-dvh">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-surface px-3 py-2 text-sm focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-dvh w-56 shrink-0 flex-col gap-4 border-r border-border bg-surface px-3 py-4 md:flex">
        <Link href="/app" aria-label="TRiage dashboard" className="px-2">
          <Logo />
        </Link>
        <button
          type="button"
          onClick={openPalette}
          data-tour="palette"
          className="flex h-9 items-center gap-2 rounded-md border border-control-border px-2 text-sm text-ink-subtle hover:text-ink"
        >
          <Search aria-hidden="true" className="size-4" />
          Search
          <span className="ml-auto flex gap-0.5" aria-hidden="true">
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>
        <nav aria-label="Main" className="flex flex-col gap-0.5">
          {nav("side")}
        </nav>
        <div className="mt-auto flex items-center gap-1">
          <ThemeToggle />
          <button
            type="button"
            onClick={openShortcuts}
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            className={ICON_BUTTON}
          >
            <Keyboard aria-hidden="true" className="size-4" />
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-border bg-surface">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 md:px-6">
            <Link href="/app" aria-label="TRiage dashboard" className="md:hidden">
              <Logo />
            </Link>
            <div className="flex min-w-0 items-center gap-2">
              {p.workspace.demo ? (
                <Badge tone="accent">Demo</Badge>
              ) : (
                <WorkspaceSwitcher workspaces={p.workspaces} current={p.workspace.id} />
              )}
            </div>
            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={openPalette}
                aria-label="Search"
                className={cn(ICON_BUTTON, "md:hidden")}
              >
                <Search aria-hidden="true" className="size-4" />
              </button>
              <span className="md:hidden">
                <ThemeToggle />
              </span>
              <span className="text-sm">{p.anonymous ? "Visitor" : p.userName}</span>
              <SignOut label={p.anonymous ? "Leave demo" : "Sign out"} />
            </div>
          </div>
          <nav aria-label="Main, compact" className="flex gap-1 overflow-x-auto px-3 pb-2 md:hidden">
            {nav("top")}
          </nav>
        </header>
        {p.workspace.demo ? (
          <div className="border-b border-border bg-accent-soft">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2 text-sm md:px-6">
              <span data-tour="persona">
                <PersonaSwitcher personas={p.personas} current={p.persona?.id} />
              </span>
              {p.persona ? (
                <span className="text-ink-muted">
                  {p.persona.name} {p.persona.does}.
                </span>
              ) : null}
              <span className="ml-auto text-ink-muted">
                Your demo workspace
                {p.hoursLeft !== null && p.workspace.expiresAt ? (
                  <>
                    {" "}
                    is deleted in <time dateTime={p.workspace.expiresAt}>about {p.hoursLeft} hours</time>
                  </>
                ) : null}
                .{" "}
                <a className="text-accent-text underline" href="/sign-up">
                  Create an account
                </a>
              </span>
            </div>
          </div>
        ) : null}
        <main id="main" tabIndex={-1} className="flex-1 focus:outline-none">
          {p.children}
        </main>
      </div>
    </div>
  );
}
