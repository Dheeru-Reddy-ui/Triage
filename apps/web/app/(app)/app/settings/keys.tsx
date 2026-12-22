"use client";

import {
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

const NAMES: Record<string, string> = {
  nvidia: "NVIDIA",
  groq: "Groq",
  openrouter: "OpenRouter",
  zai: "Z.ai",
};

export function KeysSection({
  keys,
  providers,
}: {
  keys: Array<{ provider: string; last4: string; addedAt: string }>;
  providers: string[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setBusy(true);
    setError(undefined);
    try {
      await api(`/provider-keys/${f.get("provider")}`, {
        method: "PUT",
        body: { apiKey: String(f.get("apiKey") ?? "") },
      });
      form.reset();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The key couldn't be added.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Model keys</CardTitle>
        <a href="/docs" className="text-sm underline">
          Groq setup and first review guide
        </a>
        <CardDescription>
          Bring a free NVIDIA or Groq key (or OpenRouter, Z.ai) and this workspace's AI reviews run on it
          alone, with its own capacity. Each key is checked with a one-token call, encrypted with this
          workspace's own data key, and never shown or logged again.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {keys.length > 0 ? (
          <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
            {keys.map((k) => (
              <li key={k.provider} className="flex items-center gap-4 px-3 py-2 text-sm">
                <span className="font-medium">{NAMES[k.provider] ?? k.provider}</span>
                <code className="font-mono text-xs text-ink-muted">…{k.last4}</code>
                <span className="text-xs text-ink-subtle">
                  added <LocalTime iso={k.addedAt} style="date" />
                </span>
                <Button
                  className="ml-auto"
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    await api(`/provider-keys/${k.provider}`, { method: "DELETE" }).catch((err: Error) =>
                      setError(err.message),
                    );
                    router.refresh();
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-muted">
            No keys yet: AI reviews use TRiage's shared key, 20 a day on the free plan.
          </p>
        )}
        <form
          onSubmit={add}
          className="flex flex-col gap-4 border-t border-border pt-4 sm:flex-row sm:items-end"
        >
          <Field label="Provider" className="sm:w-40">
            {(p) => (
              <Select {...p} name="provider">
                {providers.map((x) => (
                  <option key={x} value={x}>
                    {NAMES[x] ?? x}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="API key" className="grow">
            {(p) => <Input {...p} name="apiKey" type="password" autoComplete="off" required minLength={8} />}
          </Field>
          <Button type="submit" disabled={busy}>
            {busy ? "Checking…" : "Add key"}
          </Button>
        </form>
        <FormError message={error} />
      </CardContent>
    </Card>
  );
}
