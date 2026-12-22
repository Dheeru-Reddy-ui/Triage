"use client";

import { Button, Field, Input } from "@triage/ui";
import { type FormEvent, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { authClient, must } from "@/lib/auth-client";

export function ForgotForm() {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email") ?? "");
    setBusy(true);
    setError(undefined);
    try {
      await must(authClient.requestPasswordReset({ email, redirectTo: "/reset-password" }));
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The link couldn't be requested.");
    } finally {
      setBusy(false);
    }
  }

  // The same answer either way, so the page doesn't tell who has an account.
  if (sent)
    return (
      <p role="status" className="text-sm">
        If that address has an account, a link is on its way. It expires in an hour.
      </p>
    );
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Email">
        {(p) => <Input {...p} name="email" type="email" autoComplete="username" required />}
      </Field>
      <FormError message={error} />
      <Button type="submit" disabled={busy}>
        Send the link
      </Button>
    </form>
  );
}
