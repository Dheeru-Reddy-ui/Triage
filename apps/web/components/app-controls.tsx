"use client";

import { Button, Select } from "@triage/ui";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { setPreference } from "@/lib/client-api";
import type { Persona, Workspace } from "@/lib/me";

/** The demo's persona switcher (B.1): act as each person of the hero story. */
export function PersonaSwitcher({ personas, current }: { personas: Persona[]; current?: string }) {
  const router = useRouter();
  const id = useId();
  return (
    <div className="flex items-center gap-2 text-sm">
      <label htmlFor={id} className="text-ink-muted">
        Acting as
      </label>
      <Select
        id={id}
        className="h-8 w-auto"
        value={current}
        onChange={(e) => {
          setPreference("triage_persona", e.target.value);
          router.refresh();
        }}
      >
        {personas.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}, {p.title}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function WorkspaceSwitcher({ workspaces, current }: { workspaces: Workspace[]; current: string }) {
  const router = useRouter();
  if (workspaces.length < 2) {
    const w = workspaces.find((x) => x.id === current);
    return <span className="text-sm text-ink-muted">{w ? `${w.organizationName} · ${w.name}` : null}</span>;
  }
  return (
    <Select
      aria-label="Workspace"
      className="h-8 w-auto"
      value={current}
      onChange={async (e) => {
        const w = workspaces.find((x) => x.id === e.target.value);
        if (!w) return;
        setPreference("triage_workspace", w.id);
        const { authClient } = await import("@/lib/auth-client");
        await authClient.organization.setActive({ organizationId: w.organizationId });
        router.refresh();
      }}
    >
      {workspaces.map((w) => (
        <option key={w.id} value={w.id}>
          {w.organizationName} · {w.name}
        </option>
      ))}
    </Select>
  );
}

export function SignOut({ label = "Sign out" }: { label?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        // The auth client loads on the click: the app shell doesn't carry it.
        const { authClient } = await import("@/lib/auth-client");
        await authClient.signOut();
        window.location.href = "/";
      }}
    >
      {label}
    </Button>
  );
}
