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
  Select,
} from "@triage/ui";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { LocalTime } from "@/components/local-time";
import { api } from "@/lib/client-api";

export interface TokenRow {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export function TokensSection({ tokens, scopes }: { tokens: TokenRow[]; scopes: string[] }) {
  const router = useRouter();
  const [shown, setShown] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const picked = scopes.filter((s) => f.get(`scope:${s}`) === "on");
    const days = String(f.get("expires"));
    setBusy(true);
    setError(undefined);
    try {
      const r = await api<{ token: string }>("/tokens", {
        method: "POST",
        body: {
          name: String(f.get("name") ?? ""),
          scopes: picked,
          expiresInDays: days === "never" ? null : Number(days),
        },
      });
      setShown(r.token);
      form.reset();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The token couldn't be created.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">API tokens</CardTitle>
        <CardDescription>
          For the CLI, the GitHub Action, MCP clients and scripts:{" "}
          <code className="font-mono">Authorization: Bearer trg_live_…</code>. A token never does more than
          its scopes or than your role allows, and only its hash is stored.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {shown ? (
          <div
            role="status"
            className="flex flex-col gap-2 rounded-md border border-accent bg-accent-soft p-3 text-sm"
          >
            <p className="font-medium">Copy your token now. It won't be shown again.</p>
            <code className="break-all font-mono text-xs">{shown}</code>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => navigator.clipboard.writeText(shown)}>
                Copy
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShown(undefined)}>
                Done
              </Button>
            </div>
          </div>
        ) : null}
        {tokens.length > 0 ? (
          <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
            {tokens.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm">
                <span className="font-medium">{t.name}</span>
                <code className="font-mono text-xs text-ink-muted">{t.prefix}</code>
                <span className="flex flex-wrap gap-1">
                  {t.scopes.map((s) => (
                    <Badge key={s} tone="outline">
                      {s}
                    </Badge>
                  ))}
                </span>
                <span className="text-xs text-ink-subtle">
                  last used {t.lastUsedAt ? <LocalTime iso={t.lastUsedAt} style="date" /> : "never"} · expires{" "}
                  {t.expiresAt ? <LocalTime iso={t.expiresAt} style="date" /> : "never"}
                </span>
                <span className="ml-auto">
                  {t.revokedAt ? (
                    <Badge tone="block">revoked</Badge>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        setShown(undefined);
                        await api(`/tokens/${t.id}`, { method: "DELETE" }).catch((err: Error) =>
                          setError(err.message),
                        );
                        router.refresh();
                      }}
                    >
                      Revoke
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-muted">No tokens yet.</p>
        )}
        <form onSubmit={create} className="flex flex-col gap-4 border-t border-border pt-4">
          <h3 className="text-sm font-semibold">New token</h3>
          <Field label="Name">
            {(p) => <Input {...p} name="name" placeholder="GitHub Action" required maxLength={80} />}
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Scopes</legend>
            <div className="grid sm:grid-cols-2">
              {scopes.map((s) => (
                // Rows 28 px apart keep each 16 px box clear of the next (WCAG 2.5.8).
                <label key={s} className="flex min-h-7 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-accent"
                    name={`scope:${s}`}
                    defaultChecked={s === "reviews:read" || s === "reviews:write"}
                  />
                  <code className="font-mono text-xs">{s}</code>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Expires">
            {(p) => (
              <Select {...p} name="expires" defaultValue="90">
                <option value="30">in 30 days</option>
                <option value="90">in 90 days</option>
                <option value="365">in a year</option>
                <option value="never">never</option>
              </Select>
            )}
          </Field>
          <FormError message={error} />
          <Button type="submit" disabled={busy} className="self-start">
            Create token
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
