import { Badge, Logo } from "@triage/ui";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { PersonaSwitcher, SignOut, WorkspaceSwitcher } from "@/components/app-controls";
import type { Persona } from "@/lib/me";
import { apiJson, getMe } from "@/lib/server-api";

/** The signed-in app: every page under /app needs a session and a workspace. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  await connection();
  const me = await getMe();
  if (me === null) redirect("/sign-in");
  if (!me)
    return (
      <main className="mx-auto max-w-3xl px-6 py-16 text-sm text-ink-muted">
        The TRiage API is not reachable right now. Try again in a moment.
      </main>
    );
  if (!me.workspace) redirect("/onboarding");
  const ws = me.workspace;
  const personas = ws.demo
    ? ((await apiJson<{ personas: Persona[] }>("/v1/demo/personas"))?.personas ?? [])
    : [];
  const hoursLeft = ws.expiresAt
    ? Math.max(0, Math.round((Date.parse(ws.expiresAt) - Date.now()) / 3_600_000))
    : null;
  const nav = [
    ["/app/changes", "Changes"],
    ["/app/reviews", "Reviews"],
    ["/app/settings", "Settings"],
  ];
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-6 py-3">
          <a href="/app/changes" aria-label="TRiage, changes">
            <Logo />
          </a>
          <nav aria-label="Main" className="flex gap-1">
            {nav.map(([href, label]) => (
              <a
                key={href}
                href={href}
                className="rounded-md px-2 py-1 text-sm text-ink-muted hover:bg-surface-muted hover:text-ink"
              >
                {label}
              </a>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            {ws.demo ? (
              <Badge tone="accent">Demo</Badge>
            ) : (
              <WorkspaceSwitcher workspaces={me.workspaces ?? []} current={ws.id} />
            )}
            <span className="text-sm">{me.user?.anonymous ? "Visitor" : me.user?.name}</span>
            <SignOut label={me.user?.anonymous ? "Leave demo" : "Sign out"} />
          </div>
        </div>
      </header>
      {ws.demo ? (
        <div className="border-b border-border bg-accent-soft">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-6 py-2 text-sm">
            <PersonaSwitcher personas={personas} current={me.persona?.id} />
            {me.persona ? (
              <span className="text-ink-muted">
                {me.persona.name} {me.persona.does}.
              </span>
            ) : null}
            <span className="ml-auto text-ink-muted">
              Your demo workspace{hoursLeft !== null ? ` is deleted in about ${hoursLeft} hours` : ""}.{" "}
              <a className="text-accent-text underline" href="/sign-up">
                Create an account
              </a>
            </span>
          </div>
        </div>
      ) : null}
      {children}
    </div>
  );
}
