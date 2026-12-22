"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  ApprovalSignature,
  Badge,
  Button,
  buttonVariants,
  cn,
  EmptyState,
  Panel,
  SkeletonLines,
} from "@triage/ui";
import {
  CheckCircle2,
  CircleDashed,
  Download,
  Fingerprint,
  Loader2,
  PackageCheck,
  PauseCircle,
  RotateCcw,
  ShieldAlert,
  SkipForward,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { type FormEvent, useId, useState } from "react";
import {
  addPasskey,
  EvidenceFields,
  evidenceOf,
  NeedsNote,
  type Problem,
  ProblemNote,
  problemOf,
  signManifest,
} from "@/components/approval-proof";
import { FormError } from "@/components/auth-shell";
import { PlanGraph } from "@/components/graphs";
import { LocalTime } from "@/components/local-time";
import { ReleaseTests, useTestEvidence } from "@/components/test-intelligence";
import { api } from "@/lib/client-api";
import { useRelease, useReleasePreview } from "@/lib/queries";
import {
  methodOf,
  OPEN,
  RELEASE_STATUS,
  roleName,
  STAGE_STATUS,
  stageNote,
  stageTitle,
} from "@/lib/releases";
import type { ApprovalEvidence, ReleaseDetail, ReleaseStage, StageStatus } from "@/lib/types";

export interface Viewer {
  permissions: string[];
  role?: string | undefined;
  userId?: string | undefined;
}

const ICON: Record<StageStatus, typeof CheckCircle2> = {
  pending: CircleDashed,
  running: Loader2,
  waiting: PauseCircle,
  passed: CheckCircle2,
  blocked: ShieldAlert,
  overridden: SkipForward,
  failed: XCircle,
  skipped: SkipForward,
  rejected: XCircle,
  rolled_back: RotateCcw,
  cancelled: XCircle,
};

const COLOR: Partial<Record<StageStatus, string>> = {
  passed: "text-pass",
  waiting: "text-warn",
  overridden: "text-warn",
  rolled_back: "text-warn",
  blocked: "text-block",
  failed: "text-block",
  rejected: "text-block",
  running: "text-accent-text",
};

/**
 * The auditor's bundle (P9): TRiage signs a pack of the evidence as it is now (JSON, PDF, a verifier
 * and its public key) and the browser downloads it; the PDF opens on its own too.
 */
function EvidencePack({ releaseId }: { releaseId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [made, setMade] = useState<{ id: string; packHash: string }>();
  const build = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const pack = await api<{ id: string; packHash: string }>(`/releases/${releaseId}/evidence-packs`, {
        method: "POST",
      });
      setMade(pack);
      window.location.assign(`/v1/evidence-packs/${pack.id}/bundle`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The evidence pack wasn't built.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void build()}>
        <PackageCheck aria-hidden="true" />
        {busy ? "Signing the pack…" : "Auditor bundle (ZIP)"}
      </Button>
      {made ? (
        <a
          href={`/v1/evidence-packs/${made.id}/files/evidence.pdf`}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          Evidence (PDF)
        </a>
      ) : null}
      <span role="status" className="text-xs text-ink-muted">
        {made
          ? `Signed pack ${made.packHash.slice(0, 12)}…: unzip it and run node verify.mjs to check it.`
          : ""}
      </span>
      <FormError message={error} />
    </>
  );
}

/** "3 tests: 2 passed, 1 failed". */
function runsSummary(runs: NonNullable<ApprovalEvidence["runs"]>) {
  const by = new Map<string, number>();
  for (const x of runs) by.set(x.result, (by.get(x.result) ?? 0) + 1);
  const parts = ["passed", "failed", "skipped"].flatMap((k) => (by.get(k) ? [`${by.get(k)} ${k}`] : []));
  return `${runs.length} test${runs.length === 1 ? "" : "s"}: ${parts.join(", ")}`;
}

/** A stable UTC stamp: server and browser render the same text. */
const utc = (iso: string | null) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : undefined);

function StageTimeline({ stages }: { stages: ReleaseStage[] }) {
  return (
    <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
      {stages.map((s, i) => {
        const Icon = ICON[s.status];
        const note = stageNote(s);
        const current = s.status === "running" || s.status === "waiting" || s.status === "blocked";
        return (
          <li
            key={s.id}
            aria-current={current ? "step" : undefined}
            className={cn(
              "flex flex-col gap-1 rounded-md border border-border p-3",
              current && "border-accent bg-accent-soft/30",
            )}
          >
            <span className="flex items-center gap-1.5 text-sm font-medium">
              <Icon
                aria-hidden="true"
                className={cn(
                  "size-4 shrink-0 text-ink-subtle",
                  COLOR[s.status],
                  s.status === "running" && "animate-spin motion-reduce:animate-none",
                )}
              />
              <span className="sr-only">Stage {i + 1}: </span>
              {stageTitle(s)}
            </span>
            <span className="text-xs text-ink-muted">
              <span className="font-medium">{STAGE_STATUS[s.status].label}</span>
              {note.text && note.text !== STAGE_STATUS[s.status].label ? <> · {note.text}</> : null}
              {note.at ? (
                <>
                  {" "}
                  <LocalTime iso={note.at} />
                </>
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** A button that opens a short form asking why, then does it. */
function WhyAction({
  label,
  title,
  hint,
  min = 10,
  variant = "secondary",
  confirm,
  onSubmit,
}: {
  label: string;
  title: string;
  hint: string;
  min?: number;
  variant?: "primary" | "secondary" | "danger";
  confirm: string;
  onSubmit: (why: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const id = useId();
  if (!open)
    return (
      <Button size="sm" variant={variant} onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit(why.trim());
      setOpen(false);
      setWhy("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="flex w-full flex-col gap-2 rounded-md border border-border p-3"
    >
      <label htmlFor={id} className="text-sm font-medium">
        {title}
      </label>
      <textarea
        id={id}
        value={why}
        onChange={(e) => setWhy(e.target.value)}
        rows={2}
        maxLength={1000}
        className="rounded-md border border-control-border bg-surface px-2 py-1.5 text-sm"
        aria-describedby={`${id}-hint`}
      />
      <span id={`${id}-hint`} className="text-xs text-ink-subtle">
        {hint}
      </span>
      <FormError message={error} />
      <div className="flex gap-2">
        <Button size="sm" variant={variant} type="submit" disabled={busy || why.trim().length < min}>
          {busy ? "Working…" : confirm}
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function DecisionForm({ r, stage, onDone }: { r: ReleaseDetail; stage: ReleaseStage; onDone: () => void }) {
  const needs = r.needs?.[stage.id];
  const qa = (stage.spec as { role?: string } | null)?.role === "qa";
  const report = useTestEvidence(r.id, qa).data?.report;
  const [comment, setComment] = useState("");
  const [link, setLink] = useState("");
  const [runs, setRuns] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | "passkey">();
  const [problem, setProblem] = useState<Problem>();
  const id = useId();
  const role = roleName((stage.spec as { role?: string } | null)?.role);
  const decide = async (decision: "approve" | "reject", sign = false) => {
    setProblem(undefined);
    let evidence: ApprovalEvidence | undefined;
    if (decision === "approve" && (needs?.evidence || report)) {
      const e = evidenceOf(link, report ? "" : runs);
      if (e.error) return setProblem({ message: e.error });
      evidence = report ? { ...e.evidence, reportId: report.id } : e.evidence;
    }
    setBusy(decision);
    try {
      const assertion = sign
        ? await signManifest(`/releases/${r.id}/approvals/options`, { stageId: stage.id })
        : undefined;
      await api(`/releases/${r.id}/approvals`, {
        method: "POST",
        body: {
          stageId: stage.id,
          decision,
          manifestHash: r.manifestHash,
          comment: comment.trim() || undefined,
          evidence,
          assertion,
        },
      });
      onDone();
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(undefined);
    }
  };
  const register = async () => {
    setBusy("passkey");
    setProblem(undefined);
    try {
      await addPasskey();
    } catch (e) {
      setBusy(undefined);
      return setProblem(problemOf(e, "The passkey wasn't added."));
    }
    setBusy(undefined);
    await decide("approve", true);
  };
  const signs = needs?.signature != null;
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-2 rounded-md border border-accent p-3"
    >
      <h2 id={`${id}-title`} className="text-sm font-semibold">
        Your decision as {role}: {stageTitle(stage)}
      </h2>
      <p className="text-xs text-ink-muted">
        You decide for manifest <span className="font-mono">{r.manifestHash?.slice(0, 16)}…</span>: the items
        below, in this order. If the release changes, your decision no longer counts.
      </p>
      <NeedsNote needs={needs} role={role} />
      {needs?.evidence ? (
        <EvidenceFields
          id={id}
          link={link}
          runs={runs}
          onLink={setLink}
          onRuns={setRuns}
          revision={report?.revision}
        />
      ) : null}
      <label htmlFor={id} className="text-xs font-medium">
        Comment (optional)
      </label>
      <textarea
        id={id}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        rows={2}
        maxLength={500}
        className="rounded-md border border-control-border bg-surface px-2 py-1.5 text-sm"
      />
      <ProblemNote problem={problem} />
      {problem?.noPasskey ? (
        <Button
          size="sm"
          variant="secondary"
          className="self-start"
          disabled={busy !== undefined}
          onClick={() => void register()}
        >
          <Fingerprint aria-hidden="true" />
          {busy === "passkey" ? "Adding your passkey…" : "Add a passkey and sign"}
        </Button>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy !== undefined} onClick={() => void decide("approve", signs)}>
          {signs ? <Fingerprint aria-hidden="true" /> : null}
          {busy === "approve" ? "Approving…" : signs ? "Approve with passkey" : "Approve"}
        </Button>
        {needs?.signature === "recommended" ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy !== undefined}
            onClick={() => void decide("approve")}
          >
            Approve without signing
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="danger"
          disabled={busy !== undefined}
          onClick={() => void decide("reject")}
        >
          {busy === "reject" ? "Rejecting…" : "Reject"}
        </Button>
      </div>
    </section>
  );
}

/**
 * One release (I.4 screen 6): the stage timeline, what it deploys and in which order, its approvals
 * with what each one signed, its deploys and rollbacks, the messages it sent, and its evidence. It
 * follows the workflow live; each person sees the actions their role allows.
 */
export function ReleaseDetailView({
  id,
  initial,
  viewer,
}: {
  id: string;
  initial: ReleaseDetail;
  viewer: Viewer;
}) {
  const { data } = useRelease(id, initial);
  const r = data ?? initial;
  const client = useQueryClient();
  const refresh = () => void client.invalidateQueries({ queryKey: ["release", id] });
  const can = (p: string) => viewer.permissions.includes(p);
  const transports = r.items.filter((i) => i.kind === "transport").map((i) => i.ref);
  const preview = useReleasePreview(r.route.production, transports);
  const open = OPEN.has(r.status);

  const waitingApproval = r.stages.find(
    (s) => s.status === "waiting" && (s.kind === "approval" || s.kind === "post_review"),
  );
  const mayDecide =
    waitingApproval !== undefined &&
    viewer.role !== undefined &&
    (viewer.role === "admin" ||
      viewer.role === (waitingApproval.spec as { role?: string } | null)?.role ||
      waitingApproval.request?.delegatedTo === viewer.userId);
  const blocked = r.stages.find((s) => s.status === "blocked");
  const windowWaiting = r.stages.find((s) => s.kind === "window" && s.status === "waiting");
  const live = r.deployments.filter((d) => d.status === "deployed");

  const post = async (path: string, body: unknown) => {
    await api(`/releases/${r.id}/${path}`, { method: "POST", body });
    refresh();
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={RELEASE_STATUS[r.status].tone}>{RELEASE_STATUS[r.status].label}</Badge>
        {r.kind === "urgent" ? <Badge tone="warn">Urgent fix</Badge> : null}
        <span className="text-ink-muted">
          {r.route.test} → {r.route.production}
        </span>
        {r.plannedFor ? (
          <span className="text-ink-muted">
            · planned for <LocalTime iso={r.plannedFor} />
          </span>
        ) : null}
        {r.createdBy ? (
          <span className="text-ink-muted">
            · created by {r.createdBy}
            {r.via === "autopilot" ? " from the autopilot's proposal" : ""}
          </span>
        ) : null}
        {r.manifestHash ? (
          <span className="font-mono text-xs text-ink-subtle" title={`Manifest SHA-256 ${r.manifestHash}`}>
            manifest {r.manifestHash.slice(0, 12)}…
          </span>
        ) : null}
      </div>

      <section aria-labelledby="stages-title" className="flex flex-col gap-2">
        <h2 id="stages-title" className="text-sm font-semibold">
          Stages
        </h2>
        <StageTimeline stages={r.stages} />
      </section>

      {mayDecide && waitingApproval ? <DecisionForm r={r} stage={waitingApproval} onDone={refresh} /> : null}

      <div className="flex flex-wrap items-start gap-2">
        {blocked && can("releases:deploy") ? (
          <WhyAction
            label={`Override ${stageTitle(blocked).toLowerCase()}`}
            title={`Why go past ${stageTitle(blocked).toLowerCase()}?`}
            hint="At least 10 characters. It goes into the release's evidence and the audit log."
            confirm="Override"
            variant="danger"
            onSubmit={(why) => post("override", { stageId: blocked.id, justification: why })}
          />
        ) : null}
        {windowWaiting && can("releases:deploy") ? (
          <WhyAction
            label="Deploy now"
            title="Why deploy outside the change window?"
            hint="At least 10 characters. It goes into the release's evidence and the audit log."
            confirm="Deploy now"
            onSubmit={(why) => post("deploy", { justification: why })}
          />
        ) : null}
        {open && live.length === 0 && can("releases:write") ? (
          <WhyAction
            label="Cancel release"
            title="Why cancel this release?"
            hint="At least 3 characters."
            min={3}
            confirm="Cancel the release"
            variant="danger"
            onSubmit={(why) => post("cancel", { reason: why })}
          />
        ) : null}
        {live.length > 0 && can("releases:deploy") && r.status !== "rolled_back" ? (
          <WhyAction
            label={`Roll back (${live.length})`}
            title="Why roll this release back?"
            hint="Undoes what it deployed, newest first. At least 10 characters."
            confirm="Roll back"
            variant="danger"
            onSubmit={(why) => post("rollback", { reason: why })}
          />
        ) : null}
        <a
          href={`/v1/releases/${r.id}/evidence`}
          download
          className={buttonVariants({ variant: "secondary", size: "sm" })}
        >
          <Download aria-hidden="true" />
          Evidence (JSON)
        </a>
        {can("audit:read") && r.manifestHash ? <EvidencePack releaseId={r.id} /> : null}
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-6">
          <Panel id="items" title={`Items (${r.items.length})`}>
            <ul className="flex flex-col divide-y divide-border text-sm">
              {r.items.map((i) => (
                <li key={i.id} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
                  {i.kind === "transport" ? (
                    <Link
                      href={`/app/changes/${i.ref}?target=${r.route.production}`}
                      className="inline-flex min-h-6 items-center font-mono text-xs text-accent-text hover:underline"
                    >
                      {i.ref}
                    </Link>
                  ) : (
                    <span className="font-mono text-xs">
                      {i.ref}
                      {i.version ? ` ${i.version}` : ""}
                    </span>
                  )}
                  <Badge tone="outline">
                    {i.kind === "transport"
                      ? "ABAP transport"
                      : i.kind === "cpi_package"
                        ? "CPI package"
                        : "MTA archive"}
                  </Badge>
                  <span className="min-w-0 flex-1 text-ink-muted">{i.title}</span>
                </li>
              ))}
            </ul>
          </Panel>
          {transports.length > 0 ? (
            <Panel id="plan" title="Import plan">
              {preview.isPending ? (
                <SkeletonLines lines={4} label="Planning" />
              ) : preview.data ? (
                <PlanGraph
                  changes={preview.data.changes.map((c) => ({
                    id: c.id,
                    description: c.description,
                    requested: c.requested,
                    latest: c.latest,
                  }))}
                  edges={preview.data.plan.edges}
                  height={240}
                />
              ) : (
                <p className="text-sm text-ink-muted">The plan couldn't be drawn just now.</p>
              )}
            </Panel>
          ) : null}
          <Panel id="deployments" title="Deploys">
            {r.deployments.length === 0 ? (
              <EmptyState title="Nothing deployed yet">
                Deploys appear here as the workflow imports each item.
              </EmptyState>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <caption className="sr-only">What this release deployed, in order</caption>
                  <thead>
                    <tr className="text-left text-xs text-ink-subtle">
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        System
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        Item
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        Result
                      </th>
                      <th scope="col" className="py-1.5 pr-3 font-semibold">
                        When
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.deployments.map((d) => (
                      <tr key={d.id} className="border-t border-border align-top">
                        <td className="py-1.5 pr-3 font-mono text-xs">{d.system}</td>
                        <td className="py-1.5 pr-3 font-mono text-xs">
                          {d.ref}
                          {d.version ? ` ${d.version}` : ""}
                        </td>
                        <td className="py-1.5 pr-3">
                          <Badge
                            tone={
                              d.status === "deployed" ? "pass" : d.status === "rolled_back" ? "warn" : "block"
                            }
                          >
                            {d.status === "rolled_back"
                              ? "Rolled back"
                              : d.status === "deployed"
                                ? "Deployed"
                                : "Failed"}
                            {d.rc !== null ? ` · RC ${d.rc}` : ""}
                          </Badge>
                          {d.message && d.status !== "deployed" ? (
                            <span className="block text-xs text-ink-muted">{d.message}</span>
                          ) : null}
                        </td>
                        <td className="py-1.5 pr-3 text-xs text-ink-muted">
                          {d.at ? <LocalTime iso={d.at} /> : "–"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>

        <div className="flex flex-col gap-6">
          {r.manifestHash ? (
            <ReleaseTests
              key={r.status}
              id={r.id}
              approved={
                r.approvals.find(
                  (a) =>
                    a.counted &&
                    a.decision === "approve" &&
                    r.stages.some(
                      (s) => s.id === a.stageId && s.spec?.kind === "approval" && s.spec.role === "qa",
                    ),
                )?.evidence?.runs
              }
            />
          ) : null}
          <Panel id="approvals" title="Approvals">
            <div className="flex flex-col gap-2">
              {r.stages
                .filter((s) => s.kind === "approval" || s.kind === "post_review")
                .map((s) => {
                  const given = r.approvals.filter((a) => a.stageId === s.id);
                  const role = roleName((s.spec as { role?: string } | null)?.role);
                  if (given.length === 0)
                    return (
                      <ApprovalSignature
                        key={s.id}
                        state="pending"
                        signature={{
                          signer: s.status === "waiting" ? `Waiting for ${role}` : stageTitle(s),
                          role,
                          method: r.needs?.[s.id]?.signature === "required" ? "passkey" : "app",
                        }}
                      />
                    );
                  return given.map((a) => (
                    <ApprovalSignature
                      key={a.id}
                      state={a.decision === "reject" ? "rejected" : "signed"}
                      signature={{
                        signer: a.actor ?? "Someone",
                        role: roleName(a.role),
                        method: a.signed ? "passkey" : methodOf(a.via),
                        at: utc(a.at),
                        manifestHash: a.manifestHash,
                        verified: a.signed,
                      }}
                    />
                  ));
                })}
              {r.approvals.some((a) => a.comment) ? (
                <ul className="flex flex-col gap-1 text-xs text-ink-muted">
                  {r.approvals
                    .filter((a) => a.comment)
                    .map((a) => (
                      <li key={a.id}>
                        <span className="font-medium text-ink">{a.actor}:</span> {a.comment}
                      </li>
                    ))}
                </ul>
              ) : null}
              {r.approvals.some((a) => a.evidence) ? (
                <ul aria-label="Test evidence" className="flex flex-col gap-1 text-xs text-ink-muted">
                  {r.approvals
                    .filter((a) => a.evidence)
                    .map((a) => (
                      <li key={a.id} className="break-words">
                        <span className="font-medium text-ink">{a.actor}'s evidence:</span>{" "}
                        {a.evidence?.link ? (
                          <a
                            href={a.evidence.link}
                            className="underline"
                            rel="noopener noreferrer"
                            target="_blank"
                          >
                            {a.evidence.link}
                          </a>
                        ) : null}
                        {a.evidence?.link && a.evidence.runs?.length ? "; " : null}
                        {a.evidence?.runs?.length ? runsSummary(a.evidence.runs) : null}
                      </li>
                    ))}
                </ul>
              ) : null}
              <p className="text-xs text-ink-subtle">
                Each decision names the manifest it was given for. A passkey signature covers that manifest's
                hash: the evidence pack carries it with the passkey's public key, so it checks without TRiage.
              </p>
            </div>
          </Panel>
          {r.overrides.length > 0 ? (
            <Panel id="overrides" title="Overrides">
              <ul className="flex flex-col gap-2 text-sm">
                {r.overrides.map((o) => (
                  <li key={o.id} className="flex flex-col gap-0.5">
                    <span>
                      <span className="font-medium">{o.actor}</span>{" "}
                      <span className="text-ink-muted">
                        {o.kind === "window" ? "deployed outside the window" : `went past ${o.stageId}`}
                      </span>
                    </span>
                    <span className="text-xs text-ink-muted">“{o.justification}”</span>
                    {o.at ? <LocalTime iso={o.at} className="text-xs text-ink-subtle" /> : null}
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          <Panel id="messages" title="Messages sent">
            {r.notifications.length === 0 ? (
              <p className="text-sm text-ink-muted">No approval requests sent yet.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border text-sm">
                {r.notifications.map((n) => (
                  <li
                    key={`${n.channel}-${n.recipient}-${n.at}`}
                    className="flex flex-wrap items-center gap-x-2 py-1.5"
                  >
                    <Badge tone="outline">{n.channel === "inapp" ? "In the app" : n.channel}</Badge>
                    <span className="min-w-0 flex-1 truncate text-xs">{n.subject ?? n.recipient}</span>
                    <Badge tone={n.status === "sent" ? "pass" : n.status === "failed" ? "block" : "neutral"}>
                      {n.status}
                    </Badge>
                    {n.error ? <span className="w-full text-xs text-ink-muted">{n.error}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
