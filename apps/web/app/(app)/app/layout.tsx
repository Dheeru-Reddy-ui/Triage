import { redirect } from "next/navigation";
import { connection } from "next/server";
import { type ReactNode, Suspense } from "react";
import { AppShell } from "@/components/app-shell";
import { LiveEvents } from "@/components/live-events";
import { PaletteLoader } from "@/components/palette-loader";
import { Providers } from "@/components/providers";
import { Shortcuts } from "@/components/shortcuts";
import { Tour } from "@/components/tour";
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
  return (
    <Providers>
      <AppShell
        workspace={ws}
        workspaces={me.workspaces ?? []}
        userName={me.user?.name ?? ""}
        anonymous={Boolean(me.user?.anonymous)}
        personas={personas}
        persona={me.persona}
        hoursLeft={hoursLeft}
      >
        {children}
      </AppShell>
      <LiveEvents />
      <Shortcuts />
      <PaletteLoader />
      <Suspense>
        <Tour />
      </Suspense>
    </Providers>
  );
}
