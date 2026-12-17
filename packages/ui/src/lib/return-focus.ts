"use client";

import { useRef } from "react";

/**
 * Focus handling for a Radix dialog opened from state or a shortcut. Radix gives focus back to its
 * Dialog.Trigger on close; with no trigger, focus would fall to the page and a keyboard user would
 * start over from the top (WCAG 2.4.3). This remembers what had focus when the dialog opened and
 * returns it there. Spread the result on Dialog.Content.
 */
export function useReturnFocus() {
  const from = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      // Called before Radix moves focus into the dialog: the active element is still the opener.
      from.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    onCloseAutoFocus: (e: Event) => {
      const el = from.current;
      from.current = null;
      if (el?.isConnected && el !== document.body) {
        e.preventDefault();
        el.focus();
      }
    },
  };
}
