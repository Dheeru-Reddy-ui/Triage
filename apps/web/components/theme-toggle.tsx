"use client";

import { Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { applyTheme, resolvedTheme } from "@/lib/theme";

/**
 * Flips between light and dark, starting from the theme in effect, so every press changes what you
 * see. Following the OS setting again is in the command palette. The button names the theme in effect
 * and what a press does.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  useEffect(() => {
    const sync = () => setTheme(resolvedTheme());
    sync();
    const os = window.matchMedia("(prefers-color-scheme: dark)");
    window.addEventListener("triage-theme", sync);
    os.addEventListener("change", sync);
    return () => {
      window.removeEventListener("triage-theme", sync);
      os.removeEventListener("change", sync);
    };
  }, []);
  const next = theme === "dark" ? "light" : "dark";
  const Icon = theme === "dark" ? Moon : Sun;
  return (
    <button
      type="button"
      onClick={() => {
        // Paint the new icon first. Coalesce rapid toggles before restyling the entire document.
        setTheme(next);
        schedulePalette(next);
      }}
      aria-label={`Theme: ${theme}. Switch to ${next}`}
      title={`Theme: ${theme} (switch to ${next})`}
      className={
        className ??
        "inline-flex size-8 items-center justify-center rounded-md text-ink-muted hover:bg-surface-muted hover:text-ink"
      }
    >
      <Icon aria-hidden="true" className="size-4" />
    </button>
  );
}

let pending: number | undefined;
function schedulePalette(choice: "light" | "dark") {
  if (pending !== undefined) cancelAnimationFrame(pending);
  pending = requestAnimationFrame(() => {
    pending = requestAnimationFrame(() => {
      pending = undefined;
      applyTheme(choice);
    });
  });
}
