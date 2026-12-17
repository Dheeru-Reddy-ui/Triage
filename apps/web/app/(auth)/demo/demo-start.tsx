"use client";

import { Button } from "@triage/ui";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { authClient, must } from "@/lib/auth-client";
import { api, setPreference } from "@/lib/client-api";

/** Starts a visitor's own demo workspace: an anonymous session, then the workspace, then the app. */
export function DemoStart({ next, persona }: { next: string; persona: string }) {
  const router = useRouter();
  const started = useRef(false);
  const [error, setError] = useState<string>();

  const start = async () => {
    setError(undefined);
    try {
      const s = await authClient.getSession();
      const user = s.data?.user as { isAnonymous?: boolean } | undefined;
      if (s.data && !user?.isAnonymous) {
        // Already signed in with an account: no demo workspace, just the screen the link pointed at.
        router.replace(next);
        return;
      }
      if (!s.data) await must(authClient.signIn.anonymous());
      await api("/demo", { method: "POST" });
      setPreference("triage_persona", persona);
      router.replace(next);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The demo couldn't start.");
    }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  });

  return (
    <div className="flex flex-col gap-4" aria-live="polite">
      {error ? (
        <>
          <FormError message={error} />
          <Button onClick={start}>Try again</Button>
        </>
      ) : (
        <p className="text-sm text-ink-muted">Setting up your demo workspace…</p>
      )}
    </div>
  );
}
