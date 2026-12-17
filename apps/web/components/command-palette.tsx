"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Backdrop, StatusPill, useReturnFocus } from "@triage/ui";
import { Command } from "cmdk";
import { Compass, Keyboard, MonitorCog, Search, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { HERO, NAV } from "@/lib/nav";
import { useChanges } from "@/lib/queries";
import { applyTheme, resolvedTheme } from "@/lib/theme";
import { openShortcuts } from "./shortcuts";
import { startTour } from "./tour";

const ITEM =
  "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-ink data-[selected=true]:bg-accent-soft";
const GROUP =
  "px-1 py-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-ink-subtle";

/**
 * The command palette (I.4): Ctrl/⌘ K or `/` anywhere. Jumps to a screen, finds a change by id,
 * author or description, and runs a few actions. Filtering is ours: thousands of changes would be too
 * many items to hand to cmdk.
 */
export function CommandPalette({ initiallyOpen = false }: { initiallyOpen?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(initiallyOpen);
  const [query, setQuery] = useState("");
  // Loaded when the palette first opens, then shared with the changes screen's cache.
  const changes = useChanges(undefined, open);

  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener("triage-palette", on);
    return () => window.removeEventListener("triage-palette", on);
  }, []);

  const q = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (q.length < 2 || !changes.data) return [];
    const out = [];
    for (const c of changes.data.changes) {
      if (
        c.id.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q)
      )
        out.push(c);
      if (out.length >= 8) break;
    }
    return out;
  }, [q, changes.data]);

  const has = (label: string) => !q || label.toLowerCase().includes(q);
  const go = (href: string) => {
    setOpen(false);
    setQuery("");
    router.push(href);
  };
  const run = (fn: () => void) => {
    setOpen(false);
    setQuery("");
    fn();
  };
  const actions = [
    {
      label: `Open the hero change, ${HERO.change}`,
      icon: Sparkles,
      fn: () => go(`/app/changes/${HERO.change}?target=${HERO.target}`),
    },
    {
      label: "Switch between light and dark",
      icon: MonitorCog,
      fn: () => run(() => applyTheme(resolvedTheme() === "dark" ? "light" : "dark")),
    },
    { label: "Follow the system theme", icon: MonitorCog, fn: () => run(() => applyTheme("system")) },
    { label: "Show keyboard shortcuts", icon: Keyboard, fn: () => run(openShortcuts) },
    { label: "Take the tour", icon: Compass, fn: () => run(startTour) },
  ];
  const nav = NAV.filter((n) => has(`go to ${n.label}`));
  const acts = actions.filter((a) => has(a.label));
  const idLike = /^[a-z0-9]{3}k\d{6}$/i.test(query.trim());

  const focus = useReturnFocus();
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
    >
      <Dialog.Portal>
        <Backdrop className="z-40 bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          {...focus}
          className="fixed top-[15dvh] left-1/2 z-50 w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-lg border border-border bg-surface shadow-md"
        >
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <Command shouldFilter={false} label="Command palette" loop>
            <div className="flex items-center gap-2 border-b border-border px-3">
              <Search aria-hidden="true" className="size-4 text-ink-subtle" />
              <Command.Input
                value={query}
                onValueChange={setQuery}
                placeholder="Go to a screen, find a change, run an action…"
                className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-ink-subtle"
              />
            </div>
            <Command.List className="max-h-[50dvh] overflow-y-auto p-1">
              <Command.Empty className="px-3 py-6 text-center text-sm text-ink-muted">
                {q.length >= 2 && changes.isPending ? "Loading changes…" : "Nothing matches."}
              </Command.Empty>
              {idLike && !matches.some((m) => m.id.toLowerCase() === q) ? (
                <Command.Group heading="Change" className={GROUP}>
                  <Command.Item
                    value={`open-${q}`}
                    className={ITEM}
                    onSelect={() => go(`/app/changes/${query.trim().toUpperCase()}`)}
                  >
                    Open {query.trim().toUpperCase()}
                  </Command.Item>
                </Command.Group>
              ) : null}
              {matches.length > 0 ? (
                <Command.Group heading="Changes" className={GROUP}>
                  {matches.map((c) => (
                    <Command.Item
                      key={c.id}
                      value={`change-${c.id}`}
                      className={ITEM}
                      onSelect={() => go(`/app/changes/${c.id}`)}
                    >
                      <span className="font-mono text-xs">{c.id}</span>
                      <span className="truncate text-ink-muted">{c.description}</span>
                      {c.latest ? (
                        <StatusPill
                          className="ml-auto"
                          size="sm"
                          decision={c.latest.decision}
                          needsHuman={c.latest.needsHuman}
                        />
                      ) : null}
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}
              {nav.length > 0 ? (
                <Command.Group heading="Go to" className={GROUP}>
                  {nav.map((n) => (
                    <Command.Item
                      key={n.href}
                      value={`nav-${n.href}`}
                      className={ITEM}
                      onSelect={() => go(n.href)}
                    >
                      <n.icon aria-hidden="true" className="size-4 text-ink-subtle" />
                      {n.label}
                      <span className="ml-auto font-mono text-xs text-ink-subtle">g {n.key}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}
              {acts.length > 0 ? (
                <Command.Group heading="Actions" className={GROUP}>
                  {acts.map((a) => (
                    <Command.Item key={a.label} value={`act-${a.label}`} className={ITEM} onSelect={a.fn}>
                      <a.icon aria-hidden="true" className="size-4 text-ink-subtle" />
                      {a.label}
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
