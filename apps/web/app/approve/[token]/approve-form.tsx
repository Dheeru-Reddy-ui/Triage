"use client";

import { Button } from "@triage/ui";
import { Fingerprint } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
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
import { ReleaseTests, useTestEvidence } from "@/components/test-intelligence";
import { api, setPreference } from "@/lib/client-api";
import { roleName, STAGE_STATUS } from "@/lib/releases";
import type { ApprovalEvidence, ApprovalLinkView } from "@/lib/types";

export function SwitchWorkspace({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>It belongs to {name}.</p>
      <Button
        className="self-start"
        onClick={() => {
          setPreference("triage_workspace", id);
          router.refresh();
        }}
      >
        Switch to {name}
      </Button>
    </div>
  );
}

export function ApproveForm({
  token,
  view,
  viewerRole,
}: {
  token: string;
  view: ApprovalLinkView;
  viewerRole: string;
}) {
  const needs = view.needs ?? undefined;
  const qa = view.canDecide && (view.stage.spec as { role?: string } | null)?.role === "qa";
  const report = useTestEvidence(view.release.id, qa).data?.report;
  const [comment, setComment] = useState("");
  const [link, setLink] = useState("");
  const [runs, setRuns] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | "passkey">();
  const [done, setDone] = useState<"approve" | "reject">();
  const [problem, setProblem] = useState<Problem>();
  const id = useId();

  if (done)
    return (
      <p role="status" className="rounded-md bg-pass-soft px-3 py-2 text-pass">
        {done === "approve" ? "Approved" : "Rejected"}. The release has your decision.{" "}
        <Link href={`/app/releases/${view.release.id}`} className="underline">
          Follow it
        </Link>
      </p>
    );
  if (!view.canDecide) {
    const why =
      view.stage.status !== "waiting"
        ? `This approval isn't waiting any more: it's ${STAGE_STATUS[view.stage.status].label.toLowerCase()}.`
        : !view.current
          ? "The release changed after this link was sent. Open it in TRiage to decide on what it is now."
          : `This approval is for another role; you're ${viewerRole || "a member without it"}.`;
    return <p className="rounded-md bg-surface-muted px-3 py-2">{why}</p>;
  }
  const path = `/approval-links/${encodeURIComponent(token)}`;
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
      const assertion = sign ? await signManifest(`${path}/options`) : undefined;
      await api(path, {
        method: "POST",
        body: { decision, comment: comment.trim() || undefined, evidence, assertion },
      });
      setDone(decision);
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
  const role = roleName((view.stage.spec as { role?: string } | null)?.role);
  return (
    <div className="flex flex-col gap-2">
      <NeedsNote needs={needs} role={role} />
      {qa ? <ReleaseTests id={view.release.id} /> : null}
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
        <Button variant="secondary" disabled={busy !== undefined} onClick={() => void register()}>
          <Fingerprint aria-hidden="true" />
          {busy === "passkey" ? "Adding your passkey…" : "Add a passkey and sign"}
        </Button>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <Button size="lg" disabled={busy !== undefined} onClick={() => void decide("approve", signs)}>
          {signs ? <Fingerprint aria-hidden="true" /> : null}
          {busy === "approve" ? "Approving…" : signs ? "Approve with passkey" : "Approve"}
        </Button>
        <Button
          size="lg"
          variant="danger"
          disabled={busy !== undefined}
          onClick={() => void decide("reject")}
        >
          {busy === "reject" ? "Rejecting…" : "Reject"}
        </Button>
      </div>
      {needs?.signature === "recommended" ? (
        <Button variant="ghost" disabled={busy !== undefined} onClick={() => void decide("approve")}>
          Approve without signing
        </Button>
      ) : null}
    </div>
  );
}
