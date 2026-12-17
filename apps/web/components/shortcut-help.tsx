"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Backdrop, Kbd, useReturnFocus } from "@triage/ui";
import { X } from "lucide-react";
import { NAV } from "@/lib/nav";

interface Shortcut {
  keys: string[];
  /** "+": pressed together; "then": one after the other. */
  join?: "+" | "then";
  what: string;
}

const LIST: Shortcut[] = [
  { keys: ["Ctrl", "K"], join: "+", what: "Open the command palette (⌘ K on a Mac)" },
  { keys: ["/"], what: "Search on this page, or open the palette" },
  { keys: ["j"], what: "Next item in a list" },
  { keys: ["k"], what: "Previous item in a list" },
  { keys: ["Enter"], what: "Open the focused item" },
  { keys: ["Esc"], what: "Close a dialog or the evidence" },
  { keys: ["?"], what: "Show these shortcuts" },
  ...NAV.map((n): Shortcut => ({ keys: ["g", n.key], join: "then", what: `Go to ${n.label}` })),
];

/** The shortcut help (I.4): every key, in a dialog. Loaded the first time someone asks for it. */
export function ShortcutHelp({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const focus = useReturnFocus();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Backdrop className="z-40 bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          {...focus}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[85dvh] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-lg border border-border bg-surface p-5 shadow-md"
        >
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-base font-semibold">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              className="inline-flex size-8 items-center justify-center rounded-sm text-ink-muted hover:bg-surface-muted"
            >
              <X aria-hidden="true" className="size-4" />
            </Dialog.Close>
          </div>
          <table className="text-sm">
            <caption className="sr-only">Keys and what they do</caption>
            <thead className="sr-only">
              <tr>
                <th scope="col">Keys</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {LIST.map((s) => (
                <tr key={s.what} className="border-b border-border last:border-0">
                  <td className="py-1.5 pr-4 whitespace-nowrap">
                    {s.keys.map((k, i) => (
                      <span key={k}>
                        {i > 0 ? <span className="px-1 text-xs text-ink-subtle">{s.join}</span> : null}
                        <Kbd>{k}</Kbd>
                      </span>
                    ))}
                  </td>
                  <td className="py-1.5 text-ink-muted">{s.what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
