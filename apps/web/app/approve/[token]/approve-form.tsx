"use client";

import { Button } from "@triage/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { setPreference } from "@/lib/client-api";
import { STAGE_STATUS } from "@/lib/releases";
import type { ApprovalLinkView } from "@/lib/types";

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
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject">();
  const [done, setDone] = useState<"approve" | "reject">();
  const [error, setError] = useState<string>();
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
  const decide = async (decision: "approve" | "reject") => {
    setBusy(decision);
    setError(undefined);
    try {
      const res = await fetch(`/v1/approval-links/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ decision, comment: comment.trim() || undefined }),
      });
      if (!res.ok)
        throw new Error(
          ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `failed (${res.status})`,
        );
      setDone(decision);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your decision wasn't recorded.");
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <div className="flex flex-col gap-2">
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
      <FormError message={error} />
      <div className="grid grid-cols-2 gap-2">
        <Button size="lg" disabled={busy !== undefined} onClick={() => void decide("approve")}>
          {busy === "approve" ? "Approving…" : "Approve"}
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
    </div>
  );
}
