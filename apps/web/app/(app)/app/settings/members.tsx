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
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { authClient, must } from "@/lib/auth-client";

const ROLES = ["admin", "release_manager", "developer", "qa", "cab", "auditor"] as const;
const label = (r: string) => r.replace("_", " ");

interface Org {
  members: Array<{ id: string; role: string; userId: string; user: { name: string; email: string } }>;
  invitations: Array<{ id: string; email: string; role: string; status: string; expiresAt: string | Date }>;
}

export function MembersSection({ admin, selfId }: { admin: boolean; selfId?: string }) {
  const [org, setOrg] = useState<Org>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setOrg((await must(authClient.organization.getFullOrganization())) as unknown as Org);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Members couldn't be loaded.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setBusy(true);
    setError(undefined);
    try {
      await must(
        authClient.organization.inviteMember({
          email: String(f.get("email") ?? ""),
          // The client only knows Better Auth's default role names; the API checks ours.
          role: String(f.get("role")) as "admin",
        }),
      );
      form.reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The invitation couldn't be sent.");
    } finally {
      setBusy(false);
    }
  }

  const pending = org?.invitations.filter((i) => i.status === "pending") ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Members</CardTitle>
        <CardDescription>The free plan has 3 seats, counting pending invitations.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6 text-sm">
        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
          {(org?.members ?? []).map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-x-4 px-3 py-2">
              <span className="font-medium">{m.user.name}</span>
              <span className="text-ink-muted">{m.user.email}</span>
              {admin && m.userId !== selfId ? (
                <Select
                  aria-label={`Role of ${m.user.name}`}
                  className="ml-auto h-8 w-auto"
                  value={m.role}
                  onChange={async (e) => {
                    await must(
                      authClient.organization.updateMemberRole({
                        memberId: m.id,
                        role: e.target.value as "admin",
                      }),
                    ).catch((err: Error) => setError(err.message));
                    await load();
                  }}
                >
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {label(r)}
                    </option>
                  ))}
                </Select>
              ) : (
                <Badge className="ml-auto" tone="outline">
                  {label(m.role)}
                </Badge>
              )}
            </li>
          ))}
          {pending.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-x-4 px-3 py-2">
              <span className="text-ink-muted">{i.email}</span>
              <Badge tone="warn">invited as {label(i.role)}</Badge>
              <Button
                className="ml-auto"
                size="sm"
                variant="ghost"
                onClick={() => navigator.clipboard.writeText(`${window.location.origin}/invite/${i.id}`)}
              >
                Copy invite link
              </Button>
            </li>
          ))}
        </ul>
        {admin ? (
          <form
            onSubmit={invite}
            className="flex flex-col gap-4 border-t border-border pt-4 sm:flex-row sm:items-end"
          >
            <Field label="Email" className="grow">
              {(p) => <Input {...p} name="email" type="email" required />}
            </Field>
            <Field label="Role" className="sm:w-44">
              {(p) => (
                <Select {...p} name="role" defaultValue="developer">
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {label(r)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Button type="submit" disabled={busy}>
              Invite
            </Button>
          </form>
        ) : null}
        <p className="text-xs text-ink-subtle">
          A server with email set up sends the invitation. You can also copy the link and send it yourself.
        </p>
        <FormError message={error} />
      </CardContent>
    </Card>
  );
}
