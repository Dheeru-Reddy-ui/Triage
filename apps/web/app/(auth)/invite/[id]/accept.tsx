"use client";

import { Button } from "@triage/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError } from "@/components/auth-shell";
import { authClient, must } from "@/lib/auth-client";

export function AcceptInvitation({ id, signedIn }: { id: string; signedIn: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const next = encodeURIComponent(`/invite/${id}`);
  if (!signedIn)
    return (
      <div className="flex flex-col gap-3 text-sm">
        <p>Sign in, or create an account with the email address the invitation went to.</p>
        <div className="flex gap-2">
          <Button asChild>
            <a href={`/sign-up?next=${next}`}>Create account</a>
          </Button>
          <Button asChild variant="secondary">
            <a href={`/sign-in?next=${next}`}>Sign in</a>
          </Button>
        </div>
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      <FormError message={error} />
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const r = await must(authClient.organization.acceptInvitation({ invitationId: id }));
            const orgId = (r as { invitation?: { organizationId?: string } }).invitation?.organizationId;
            if (orgId) await authClient.organization.setActive({ organizationId: orgId });
            router.push("/app/changes");
            router.refresh();
          } catch (err) {
            setError(err instanceof Error ? err.message : "The invitation couldn't be accepted.");
            setBusy(false);
          }
        }}
      >
        Accept invitation
      </Button>
    </div>
  );
}
