"use client";

import { Badge, Button, StatusPill } from "@triage/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError } from "@/components/auth-shell";
import { LocalTime } from "@/components/local-time";
import { api } from "@/lib/client-api";
import { useProposal } from "@/lib/queries";
import type { ProposalAnswer, ReleaseProposal } from "@/lib/types";

/**
 * Release autopilot (plan P8): TRiage proposes the next window's bundle (what's waiting for
 * production, in an order that imports cleanly, minus what the gate or the simulation stops), and a
 * person accepts all of it or some. Accepting creates the release, planned for that window. On a
 * large landscape the simulation takes a while: the card says so and shows the proposal once it's
 * ready.
 */
export function AutopilotCard({ initial, canCreate }: { initial?: ProposalAnswer; canCreate: boolean }) {
  const { data, isError } = useProposal(initial);
  if (data?.status === "ready") return <ProposalView proposal={data} canCreate={canCreate} />;
  if (isError) return <p className="text-sm text-ink-muted">The proposal couldn't be computed just now.</p>;
  return (
    <p role="status" aria-busy="true" className="text-sm text-ink-muted">
      TRiage is planning the next window's bundle and simulating it in the test system and production. On a
      large landscape this takes a few minutes; the proposal appears here when it's ready.
    </p>
  );
}

function ProposalView({ proposal: p, canCreate }: { proposal: ReleaseProposal; canCreate: boolean }) {
  const router = useRouter();
  const [picked, setPicked] = useState(() => new Set(p.items.map((i) => i.ref)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function accept() {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api<{ id: string }>("/releases/proposal/accept", {
        method: "POST",
        body: {
          production: p.route.production,
          refs: p.items.map((i) => i.ref).filter((r) => picked.has(r)),
        },
      });
      router.push(`/app/releases/${r.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The release couldn't be created.");
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 text-sm">
      <p>
        {p.window.openNow ? (
          <>
            {p.route.production}'s window is open now
            {p.window.closesAt ? (
              <>
                {" "}
                until <LocalTime iso={p.window.closesAt} style="time" />
              </>
            ) : null}
            .
          </>
        ) : (
          <>
            {p.route.production}'s next window opens <LocalTime iso={p.window.opensAt} />.
          </>
        )}{" "}
        {p.window.freeze ? (
          <span className="text-warn">
            A freeze holds it until <LocalTime iso={p.window.freeze.until} /> ({p.window.freeze.reason}).
          </span>
        ) : null}
      </p>
      {p.items.length === 0 ? (
        <p className="text-ink-muted">Nothing is waiting for {p.route.production} that could go now.</p>
      ) : (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-xs text-ink-subtle">
            Proposed, in import order (untick what should wait)
          </legend>
          {p.items.map((i) => (
            <label key={i.ref} className="flex min-h-6 items-center gap-2">
              <input
                type="checkbox"
                className="size-4 accent-[var(--tr-accent)]"
                checked={picked.has(i.ref)}
                disabled={!canCreate}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(i.ref);
                  else next.delete(i.ref);
                  setPicked(next);
                }}
              />
              <span className="font-mono text-xs">{i.ref}</span>
              <span className="min-w-0 flex-1 truncate text-ink-muted">{i.description}</span>
              <StatusPill size="sm" decision={i.decision as "PASS" | "WARN" | "BLOCK"} />
              <Badge tone="outline">RC {i.rc}</Badge>
            </label>
          ))}
        </fieldset>
      )}
      {p.left.length > 0 ? (
        <details className="text-xs text-ink-muted">
          <summary className="cursor-pointer">{p.left.length} waiting but not proposed</summary>
          <ul className="mt-1 flex flex-col gap-0.5 pl-4">
            {p.left.map((l) => (
              <li key={l.ref}>
                <span className="font-mono">{l.ref}</span>: {l.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {p.more > 0 ? (
        <p className="text-xs text-ink-muted">
          {p.more} more wait for {p.route.production}. The autopilot looks at the oldest first; a later
          proposal includes the rest.
        </p>
      ) : null}
      {p.notes.length > 0 ? (
        <ul className="list-disc pl-5 text-xs text-ink-muted">
          {p.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
      <FormError message={error} />
      {canCreate && p.items.length > 0 ? (
        <Button
          size="sm"
          className="self-start"
          disabled={busy || picked.size === 0}
          onClick={() => void accept()}
        >
          {busy ? "Creating…" : `Create the release (${picked.size})`}
        </Button>
      ) : null}
      <p className="text-xs text-ink-subtle">{p.basis}</p>
    </div>
  );
}
