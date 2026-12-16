"use client";

import { Button, Field, Input } from "@triage/ui";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { authClient, must } from "@/lib/auth-client";
import { orgSlug } from "@/lib/slug";

/** `invited`: they arrived from an invitation, so they join that organization instead of creating one. */
export function SignUpForm({ next, invited = false }: { next: string; invited?: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("name") ?? "").trim();
    const email = String(f.get("email") ?? "").trim();
    const password = String(f.get("password") ?? "");
    const org = String(f.get("org") ?? "").trim() || `${name.split(" ")[0] || "My"}'s team`;
    if (password.length < 12) return setError("Use a password of at least 12 characters.");
    setBusy(true);
    setError(undefined);
    try {
      await must(authClient.signUp.email({ name, email, password }));
      // Every account starts in an organization with one workspace, so the first review is a click away.
      if (!invited) await must(authClient.organization.create({ name: org, slug: orgSlug(org) }));
      router.push(next);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-up failed.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <Field label="Your name">{(p) => <Input {...p} name="name" autoComplete="name" required />}</Field>
      <Field label="Work email">
        {(p) => <Input {...p} name="email" type="email" autoComplete="email" required />}
      </Field>
      <Field label="Password" hint="At least 12 characters.">
        {(p) => (
          <Input {...p} name="password" type="password" autoComplete="new-password" minLength={12} required />
        )}
      </Field>
      {invited ? null : (
        <Field label="Team or company" hint="Your organization in TRiage. You can invite people later.">
          {(p) => <Input {...p} name="org" autoComplete="organization" placeholder="Acme SAP team" />}
        </Field>
      )}
      <FormError message={error} />
      <Button type="submit" disabled={busy}>
        {busy ? "Creating your workspace…" : "Create account"}
      </Button>
    </form>
  );
}
