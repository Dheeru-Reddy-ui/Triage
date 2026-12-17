"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { NAV } from "@/lib/nav";

const ShortcutHelp = dynamic(() => import("./shortcut-help").then((m) => m.ShortcutHelp), { ssr: false });

/** Opens the command palette, the shortcut help or the tour from anywhere (buttons, the palette). */
export const openPalette = () => window.dispatchEvent(new Event("triage-palette"));
export const openShortcuts = () => window.dispatchEvent(new Event("triage-shortcuts"));

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return (
    el.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) ||
    Boolean(el.closest(".monaco-editor"))
  );
};

/** Moves focus to the next or previous `[data-nav-item]` on the page (lists, tables, findings). */
function step(dir: 1 | -1) {
  const items = [...document.querySelectorAll<HTMLElement>("[data-nav-item]")].filter(
    (el) => el.offsetParent !== null,
  );
  if (items.length === 0) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next =
    items[at < 0 ? (dir === 1 ? 0 : items.length - 1) : Math.min(items.length - 1, Math.max(0, at + dir))];
  next?.focus();
  next?.scrollIntoView({ block: "nearest" });
}

/** Keyboard shortcuts (I.4): g-prefixed navigation, j/k in lists, / to search, ? for help. */
export function Shortcuts() {
  const router = useRouter();
  const [help, setHelp] = useState(false);
  // The help dialog (Radix) loads the first time it opens, then stays for its closing focus.
  const [opened, setOpened] = useState(false);
  const pending = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openPalette();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target) || e.defaultPrevented) return;
      if (pending.current !== undefined) {
        window.clearTimeout(pending.current);
        pending.current = undefined;
        const to = NAV.find((n) => n.key === e.key.toLowerCase());
        if (to) {
          e.preventDefault();
          router.push(to.href);
        }
        return;
      }
      if (e.key === "g") {
        pending.current = window.setTimeout(() => {
          pending.current = undefined;
        }, 1200);
      } else if (e.key === "?") {
        e.preventDefault();
        setHelp(true);
      } else if (e.key === "/") {
        e.preventDefault();
        const search = document.querySelector<HTMLElement>("[data-search]");
        if (search) search.focus();
        else openPalette();
      } else if (e.key === "j") step(1);
      else if (e.key === "k") step(-1);
    };
    const onHelp = () => {
      setOpened(true);
      setHelp(true);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("triage-shortcuts", onHelp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("triage-shortcuts", onHelp);
    };
  }, [router]);

  return help || opened ? <ShortcutHelp open={help} onOpenChange={setHelp} /> : null;
}
