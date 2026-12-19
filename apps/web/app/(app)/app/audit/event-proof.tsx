"use client";

import { Button, TableCell, TableRow } from "@triage/ui";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { api } from "@/lib/client-api";
import type { EventProof } from "@/lib/types";

const short = (h: string) => `${h.slice(0, 12)}…`;

/**
 * One event's row, with its inclusion proof in its daily anchor fetched when asked for and shown
 * in a row of its own under it, across the table.
 */
export function EventRow({ seq, cols, children }: { seq: number; cols: number; children: ReactNode }) {
  const [proof, setProof] = useState<EventProof>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const proofId = `event-${seq}-proof`;
  const load = async () => {
    if (proof) {
      setProof(undefined);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      setProof(await api<EventProof>(`/audit/events/${seq}/proof`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The proof didn't load.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <TableRow id={`event-${seq}`} className="align-top target:bg-accent-soft">
        {children}
        <TableCell>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={proof !== undefined}
            aria-controls={proof ? proofId : undefined}
            disabled={busy}
            onClick={() => void load()}
          >
            {busy ? "Loading…" : proof ? "Hide proof" : "Proof"}
            <span className="sr-only"> of event {seq}</span>
          </Button>
        </TableCell>
      </TableRow>
      {proof || error ? (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={cols} id={proofId} className="bg-surface-muted">
            <FormError message={error} />
            {proof ? (
              <div role="status" className="flex flex-col gap-1 text-xs text-ink-muted">
                {proof.anchored && proof.anchor ? (
                  <>
                    <p>
                      Event {seq} is in the anchor of {proof.anchor.day} (events {proof.anchor.from}–
                      {proof.anchor.to}): leaf {(proof.index ?? 0) + 1} of {proof.size},{" "}
                      {proof.path?.length ?? 0} {proof.path?.length === 1 ? "hash" : "hashes"} to the signed
                      root <span className="font-mono">{short(proof.anchor.root)}</span>.
                    </p>
                    <p className={proof.holds ? "text-pass" : "text-block"}>
                      {proof.holds
                        ? "The path leads to the signed root."
                        : "The path doesn't lead to the signed root."}
                    </p>
                    {proof.path && proof.path.length > 0 ? (
                      <ol className="flex flex-wrap gap-x-4 font-mono">
                        {proof.path.map((h, n) => (
                          <li key={h}>
                            {n + 1}. {short(h)}
                          </li>
                        ))}
                      </ol>
                    ) : null}
                  </>
                ) : (
                  <p>Event {seq} isn't anchored yet: the next daily anchor covers it.</p>
                )}
              </div>
            ) : null}
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

/** Anchors the events since the last anchor now, instead of at the night's run (admins). */
export function AnchorNow() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();
  const [error, setError] = useState<string>();
  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api<{ anchor: { day: string; from: number; to: number } | null }>("/audit/anchors", {
        method: "POST",
      });
      setNote(
        r.anchor
          ? `Anchored events ${r.anchor.from}–${r.anchor.to} for ${r.anchor.day}.`
          : "Nothing to anchor: today's anchor is made, or there's nothing new.",
      );
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The anchor wasn't made.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run()}>
        {busy ? "Anchoring…" : "Anchor now"}
      </Button>
      <span role="status" className="text-xs text-ink-muted">
        {note ?? ""}
      </span>
      <FormError message={error} />
    </div>
  );
}
