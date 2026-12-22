"use client";

import { Button, Field, Input } from "@triage/ui";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { authClient, must } from "@/lib/auth-client";

export type SignInOptions = { github: boolean; google: boolean; passwordReset?: boolean };

export function SignInForm({ next, options }: { next: string; options?: SignInOptions }) {
  const router = useRouter();
  const [step, setStep] = useState<"password" | "code">("password");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const done = () => {
    router.push(next);
    router.refresh();
  };
  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  };

  async function password(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await attempt(async () => {
      const data = await must(
        authClient.signIn.email({
          email: String(f.get("email") ?? ""),
          password: String(f.get("password") ?? ""),
        }),
      );
      if ((data as { twoFactorRedirect?: boolean }).twoFactorRedirect) setStep("code");
      else done();
    });
  }

  async function code(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await attempt(async () => {
      await must(authClient.twoFactor.verifyTotp({ code: String(f.get("code") ?? "").replace(/\s/g, "") }));
      done();
    });
  }

  if (step === "code")
    return (
      <form onSubmit={code} className="flex flex-col gap-4">
        <Field label="Code from your authenticator app" hint="Six digits; it changes every 30 seconds.">
          {(p) => (
            <Input
              {...p}
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              autoFocus
              required
            />
          )}
        </Field>
        <FormError message={error} />
        <Button type="submit" disabled={busy}>
          Verify
        </Button>
      </form>
    );

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={password} className="flex flex-col gap-4">
        <Field label="Email">
          {(p) => <Input {...p} name="email" type="email" autoComplete="username webauthn" required />}
        </Field>
        <Field label="Password">
          {(p) => <Input {...p} name="password" type="password" autoComplete="current-password" required />}
        </Field>
        {options?.passwordReset ? (
          <a className="self-start text-sm text-accent-text underline" href="/forgot-password">
            Forgot your password?
          </a>
        ) : null}
        <FormError message={error} />
        <Button type="submit" disabled={busy}>
          Sign in
        </Button>
      </form>
      <div className="flex flex-col gap-2 border-t border-border pt-4">
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() =>
            attempt(async () => {
              await must(authClient.signIn.passkey());
              done();
            })
          }
        >
          Sign in with a passkey
        </Button>
        {options?.github ? (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => authClient.signIn.social({ provider: "github", callbackURL: next })}
          >
            Continue with GitHub
          </Button>
        ) : null}
        {options?.google ? (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => authClient.signIn.social({ provider: "google", callbackURL: next })}
          >
            Continue with Google
          </Button>
        ) : null}
      </div>
    </div>
  );
}
