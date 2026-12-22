"use client";

import { Button, Field, Input } from "@triage/ui";
import { type FormEvent, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { authClient, must } from "@/lib/auth-client";

export function ResetForm({ token }: { token: string }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const newPassword = String(new FormData(e.currentTarget).get("password") ?? "");
    setBusy(true);
    setError(undefined);
    try {
      await must(authClient.resetPassword({ newPassword, token }));
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The password couldn't be changed.");
    } finally {
      setBusy(false);
    }
  }

  if (done)
    return (
      <p role="status" className="text-sm">
        Your password is changed. Sign in with the new one.
      </p>
    );
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="New password" hint="At least 12 characters.">
        {(p) => (
          <Input
            {...p}
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            required
          />
        )}
      </Field>
      <FormError message={error} />
      <Button type="submit" disabled={busy}>
        Change password
      </Button>
    </form>
  );
}
