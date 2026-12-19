"use client";

import { Button } from "@triage/ui";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";

const WAIT_MS = 5000;
const TRIES = 24;

/**
 * A page that couldn't be read because the API was busy or away, not because there's nothing there:
 * it says so, asks again every five seconds for two minutes, and on request.
 */
export function RetryingNotice({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (tries >= TRIES) return;
    const t = setTimeout(() => {
      setTries((n) => n + 1);
      router.refresh();
    }, WAIT_MS);
    return () => clearTimeout(t);
  }, [tries, router]);
  return (
    <div className="mx-auto flex max-w-3xl flex-col items-start gap-3 px-6 py-16 text-sm">
      <p role="status" className="text-ink-muted">
        {children} {tries < TRIES ? "This page tries again by itself." : "Try again in a minute."}
      </p>
      <Button size="sm" variant="secondary" onClick={() => router.refresh()}>
        Try again now
      </Button>
    </div>
  );
}
