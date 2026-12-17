"use client";

import { Button, Field, Input } from "@triage/ui";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { authClient, must } from "@/lib/auth-client";
import { orgSlug } from "@/lib/slug";

export function OnboardingForm() {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("org") ?? "").trim();
    if (!name) return setError("Give your organization a name.");
    setBusy(true);
    try {
      await must(authClient.organization.create({ name, slug: orgSlug(name) }));
      router.push("/app/changes");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't create the organization.");
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Team or company">
        {(p) => <Input {...p} name="org" autoComplete="organization" required />}
      </Field>
      <FormError message={error} />
      <Button type="submit" disabled={busy}>
        Create organization
      </Button>
    </form>
  );
}
