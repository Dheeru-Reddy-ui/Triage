import {
  Badge,
  buttonVariants,
  EmptyState,
  Panel,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@triage/ui";
import { ShieldCheck, ShieldX } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { LocalTime } from "@/components/local-time";
import { can } from "@/lib/me";
import { apiJson, getMe } from "@/lib/server-api";
import type { AuditEvent, AuditKeys, AuditVerification, CopilotExamples } from "@/lib/types";
import { Copilot } from "./copilot";
import { AnchorNow, EventRow } from "./event-proof";

export const metadata: Metadata = { title: "Audit · TRiage" };

const PAGE = 50;
const short = (h: string, n = 12) => `${h.slice(0, n)}…`;

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      {ok ? (
        <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-pass" />
      ) : (
        <ShieldX aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-block" />
      )}
      <span>{children}</span>
    </li>
  );
}

/**
 * The audit trail (I.4 screen 7, plan P9): the hash chain checked from its first event, the daily
 * anchors (a Merkle root signed with Ed25519, and recorded in Rekor where that's on), each event with
 * its inclusion proof, the public keys to check it all without TRiage, and the copilot that answers
 * questions about it. For auditors, admins, release managers and the CAB; nobody here can change it.
 */
export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ before?: string; action?: string }>;
}) {
  await connection();
  const me = await getMe();
  if (!can(me ?? undefined, "audit:read"))
    return (
      <div className="mx-auto max-w-3xl px-4 py-10">
        <EmptyState title="The audit trail is for auditors">
          Auditors, admins, release managers and the CAB read it here. Ask one of them, or an admin for the
          auditor role.
        </EmptyState>
      </div>
    );
  const { before, action } = await searchParams;
  const query = new URLSearchParams({ limit: String(PAGE) });
  if (before && /^\d+$/.test(before)) query.set("before", before);
  if (action && action.length <= 80) query.set("action", action);
  const [verify, log, keys, copilot] = await Promise.all([
    apiJson<AuditVerification>("/v1/audit/verify", 15_000),
    apiJson<{ events: AuditEvent[]; next: number | null }>(`/v1/audit?${query}`),
    apiJson<AuditKeys>("/v1/audit/keys"),
    apiJson<CopilotExamples>("/v1/audit/copilot"),
  ]);
  const events = log?.events ?? [];
  const anchors = verify?.anchors ?? [];
  const canAnchor = can(me ?? undefined, "workspaces:manage");

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Audit trail</h1>
          <p className="max-w-3xl text-sm text-ink-muted">
            Every event is hashed with the one before it, and each day's events are anchored: their Merkle
            root is signed with TRiage's Ed25519 key. Editing or deleting any event breaks the check below at
            that event. Evidence packs carry the same proofs, so an auditor can check them without TRiage.
          </p>
        </div>
        {canAnchor ? <AnchorNow /> : null}
      </div>

      <Panel
        id="verification"
        title="Verification"
        actions={
          verify ? <Badge tone={verify.ok ? "pass" : "block"}>{verify.ok ? "Intact" : "Broken"}</Badge> : null
        }
      >
        {verify ? (
          <ul className="flex flex-col gap-2 text-sm">
            <Check ok={verify.chain.ok}>
              {verify.chain.events === 0
                ? "The log has no events yet."
                : verify.chain.ok
                  ? `The hash chain holds from event 1 to event ${verify.chain.events}.`
                  : `The hash chain breaks at event ${verify.chain.brokenAt}: ${verify.chain.reason ?? "it changed"}.`}
            </Check>
            <Check ok={anchors.every((a) => a.ok)}>
              {anchors.length === 0
                ? "No anchors yet: the first daily run anchors what's here."
                : anchors.every((a) => a.ok)
                  ? `${anchors.length} daily ${anchors.length === 1 ? "anchor" : "anchors"}: each signature verifies, each root matches its events, and each links to the one before.`
                  : `${anchors.filter((a) => !a.ok).length} of ${anchors.length} anchors fail: ${anchors
                      .filter((a) => !a.ok)
                      .map((a) => `${a.day} (${a.problems.join("; ")})`)
                      .join(", ")}.`}
            </Check>
            {verify.unanchored ? (
              <li className="pl-6 text-ink-muted">
                Events {verify.unanchored.from}–{verify.unanchored.to} aren't anchored yet: the next daily run
                anchors them.
              </li>
            ) : null}
            <li className="pl-6 text-ink-muted">
              Signed with key <span className="font-mono">{verify.key.id}</span>
              {keys?.rekor.enabled
                ? `, and each anchor is recorded in Rekor (${keys.rekor.url}).`
                : ". Recording anchors in Rekor is off for this server."}{" "}
              Checked <LocalTime iso={verify.checkedAt} />.
            </li>
          </ul>
        ) : (
          <p className="text-sm text-ink-muted">The verification didn't load. Reload to try again.</p>
        )}
      </Panel>

      {copilot ? <Copilot examples={copilot.examples} model={copilot.model} /> : null}

      <Panel
        id="events"
        title={action ? `Events: ${action}` : "Events"}
        actions={
          action || before ? (
            <Link href="/app/audit#events" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Newest events
            </Link>
          ) : null
        }
      >
        {events.length === 0 ? (
          <p className="text-sm text-ink-muted">No events{action ? ` for "${action}"` : ""}.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>What</TableHead>
                <TableHead>Subject</TableHead>
                <TableHead>Hash</TableHead>
                <TableHead>Proof</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((e) => (
                <EventRow key={e.seq} seq={e.seq} cols={7}>
                  <TableCell className="font-mono text-xs">{e.seq}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">
                    <LocalTime iso={e.at} />
                  </TableCell>
                  <TableCell className="text-xs">
                    {e.actorName ?? "TRiage"}
                    <span className="block text-ink-subtle">{e.actorType}</span>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    <Link
                      href={`/app/audit?action=${encodeURIComponent(e.action)}#events`}
                      className="hover:underline"
                    >
                      {e.action}
                    </Link>
                  </TableCell>
                  <TableCell className="text-xs">
                    {e.subjectType === "release" && e.subjectId ? (
                      <Link
                        href={`/app/releases/${e.subjectId}`}
                        className="text-accent-text hover:underline"
                      >
                        release {short(e.subjectId, 8)}
                      </Link>
                    ) : e.subjectType ? (
                      <span>
                        {e.subjectType}
                        {e.subjectId ? ` ${short(e.subjectId, 8)}` : ""}
                      </span>
                    ) : (
                      "–"
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs" title={e.hash}>
                    {short(e.hash)}
                  </TableCell>
                </EventRow>
              ))}
            </TableBody>
          </Table>
        )}
        {log?.next ? (
          <div className="mt-3">
            <Link
              href={`/app/audit?before=${log.next}${action ? `&action=${encodeURIComponent(action)}` : ""}#events`}
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              Older events
            </Link>
          </div>
        ) : null}
      </Panel>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel id="anchors" title={`Daily anchors (${anchors.length})`}>
          {anchors.length === 0 ? (
            <p className="text-sm text-ink-muted">None yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border text-sm">
              {[...anchors].reverse().map((a) => (
                <li key={a.id} className="flex flex-col gap-1 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{a.day}</span>
                    <Badge tone={a.ok ? "pass" : "block"}>{a.ok ? "Verifies" : "Fails"}</Badge>
                    <span className="text-xs text-ink-muted">
                      events {a.from}–{a.to}
                    </span>
                  </div>
                  <span className="font-mono text-xs text-ink-muted" title={a.root}>
                    root {short(a.root, 16)} · key {a.keyId}
                  </span>
                  {a.rekor ? (
                    <span className="text-xs text-ink-muted">
                      Rekor entry {a.rekor.logIndex}: {a.rekor.included ? "included" : "not included"},
                      checkpoint {a.rekor.checkpoint}
                    </span>
                  ) : null}
                  {a.problems.length > 0 ? (
                    <span className="text-xs text-block">{a.problems.join("; ")}</span>
                  ) : null}
                  <a
                    href={`/v1/audit/anchors/${a.id}/statement`}
                    className="self-start text-xs text-accent-text hover:underline"
                  >
                    Signed statement (JSON)
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel id="keys" title="Public keys">
          {keys ? (
            <div className="flex flex-col gap-3 text-sm">
              <p className="text-ink-muted">
                Anchors and evidence packs are signed with these Ed25519 keys. With the PEM and OpenSSL 3,
                anyone can check a signed statement:{" "}
                <span className="font-mono">openssl pkeyutl -verify -pubin -rawin</span>.
              </p>
              {keys.keys.map((k) => (
                <details key={k.id}>
                  <summary className="cursor-pointer">
                    <span className="font-mono">{k.id}</span>
                    {k.id === keys.current ? " (current)" : ""}
                  </summary>
                  <pre className="mt-1 overflow-x-auto rounded-md bg-surface-muted p-2 font-mono text-xs">
                    {k.publicKeyPem}
                  </pre>
                </details>
              ))}
            </div>
          ) : (
            <p className="text-sm text-ink-muted">The keys didn't load.</p>
          )}
        </Panel>
      </div>
    </div>
  );
}
