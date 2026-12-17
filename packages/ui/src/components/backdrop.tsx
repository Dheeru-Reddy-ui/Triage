"use client";

import { type ComponentProps, useEffect } from "react";
import { cn } from "../lib/cn";

let locks = 0;
let saved = "";

/**
 * A modal dialog's backdrop and scroll lock, in place of Radix's `Dialog.Overlay`. Radix locks scroll
 * by measuring the page while rendering, adding a stylesheet and setting an inherited variable on
 * <body>; together they restyle every element without the browser's style cache, on each open and each
 * close, which made a dialog take 250-400 ms to appear on a slower CPU (INP, plan I.1). This one sets
 * `overflow: hidden` on <html> alone; tokens.css keeps the scrollbar's gutter, so nothing shifts.
 * Radix still turns pointer events off on <body>; tokens.css stops that at <body>'s children, so the
 * backdrop, which covers the page, is what blocks clicks behind the dialog.
 *
 * Render it inside `Dialog.Portal`, before `Dialog.Content`: the portal mounts it while the dialog is
 * open. Clicking it is a click outside the dialog, which closes it.
 */
export function Backdrop({ className, style, ...props }: ComponentProps<"div">) {
  useEffect(() => {
    const root = document.documentElement;
    if (locks++ === 0) {
      saved = root.style.overflow;
      root.style.overflow = "hidden";
    }
    return () => {
      if (--locks === 0) root.style.overflow = saved;
    };
  }, []);
  return (
    <div
      aria-hidden="true"
      {...props}
      // A modal dialog turns pointer events off outside itself; the backdrop takes them back, so a
      // click on it closes the dialog (as Radix's overlay does).
      style={{ pointerEvents: "auto", ...style }}
      className={cn("fixed inset-0", className)}
    />
  );
}
