"use client";

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
} from "@triage/ui";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { LocalTime } from "@/components/local-time";
import { authClient, must } from "@/lib/auth-client";

interface Passkey {
  id: string;
  name?: string | null;
  createdAt: string | Date;
}

export function SecuritySection() {
  const session = authClient.useSession();
  const enabled = Boolean(
    (session.data?.user as { twoFactorEnabled?: boolean } | undefined)?.twoFactorEnabled,
  );
  const [setup, setSetup] = useState<{ secret: string; uri: string; backupCodes: string[] }>();
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();

  const loadPasskeys = useCallback(async () => {
    const r = await authClient.passkey.listUserPasskeys();
    if (r.data) setPasskeys(r.data as Passkey[]);
  }, []);
  useEffect(() => {
    void loadPasskeys();
  }, [loadPasskeys]);

  const run = async (fn: () => Promise<void>) => {
    setError(undefined);
    setNote(undefined);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
    }
  };

  async function start(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password") ?? "");
    await run(async () => {
      const r = await must(authClient.twoFactor.enable({ password }));
      const uri = (r as { totpURI: string }).totpURI;
      setSetup({
        uri,
        secret: new URL(uri).searchParams.get("secret") ?? "",
        backupCodes: (r as { backupCodes: string[] }).backupCodes,
      });
    });
  }

  async function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code") ?? "").replace(/\s/g, "");
    await run(async () => {
      await must(authClient.twoFactor.verifyTotp({ code }));
      setNote("Two-factor sign-in is on. Keep your backup codes somewhere safe.");
      await session.refetch();
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Sign-in security</CardTitle>
        <CardDescription>
          Passkeys sign you in without a password; CAB approvals will be signed with them too.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6 text-sm">
        <section aria-labelledby="passkeys" className="flex flex-col gap-3">
          <h3 id="passkeys" className="font-semibold">
            Passkeys
          </h3>
          {passkeys.length > 0 ? (
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
              {passkeys.map((p) => (
                <li key={p.id} className="flex items-center gap-4 px-3 py-2">
                  <span>{p.name || "Passkey"}</span>
                  <span className="text-xs text-ink-subtle">
                    added <LocalTime iso={new Date(p.createdAt).toISOString()} style="date" />
                  </span>
                  <Button
                    className="ml-auto"
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      run(async () => {
                        await must(authClient.passkey.deletePasskey({ id: p.id }));
                        await loadPasskeys();
                      })
                    }
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-ink-muted">No passkeys yet.</p>
          )}
          <Button
            variant="secondary"
            className="self-start"
            onClick={() =>
              run(async () => {
                await must(authClient.passkey.addPasskey({ name: navigator.platform || "Passkey" }));
                await loadPasskeys();
              })
            }
          >
            Add a passkey
          </Button>
        </section>
        <section aria-labelledby="totp" className="flex flex-col gap-3 border-t border-border pt-4">
          <h3 id="totp" className="flex items-center gap-2 font-semibold">
            Authenticator app (TOTP){" "}
            {enabled ? <Badge tone="pass">on</Badge> : <Badge tone="outline">off</Badge>}
          </h3>
          {enabled ? null : setup ? (
            <form onSubmit={confirm} className="flex flex-col gap-3">
              <p>
                Add this key to your authenticator app, then enter the code it shows. Key:{" "}
                <code className="break-all font-mono text-xs">{setup.secret}</code>
              </p>
              <details>
                <summary className="cursor-pointer text-ink-muted">Backup codes (shown once)</summary>
                <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-xs">
                  {setup.backupCodes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </details>
              <Field label="Code">
                {(p) => (
                  <Input {...p} name="code" inputMode="numeric" autoComplete="one-time-code" required />
                )}
              </Field>
              <Button type="submit" className="self-start">
                Turn on
              </Button>
            </form>
          ) : (
            <form onSubmit={start} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <Field label="Confirm your password" className="grow">
                {(p) => (
                  <Input {...p} name="password" type="password" autoComplete="current-password" required />
                )}
              </Field>
              <Button type="submit">Set up</Button>
            </form>
          )}
        </section>
        {note ? <p role="status">{note}</p> : null}
        <FormError message={error} />
      </CardContent>
    </Card>
  );
}
