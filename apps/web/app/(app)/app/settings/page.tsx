import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { BridgeSettings } from "@/components/bridge";
import { can } from "@/lib/me";
import { apiJson, getMe } from "@/lib/server-api";
import type { CalendarView, IntegrationsView } from "@/lib/types";
import { ApprovalChannels } from "./approval-channels";
import { CalendarSection } from "./calendar";
import { IntegrationsSection } from "./integrations";
import { KeysSection } from "./keys";
import { MembersSection } from "./members";
import { SecuritySection } from "./security";
import { type TokenRow, TokensSection } from "./tokens";
import { type Usage, WorkspaceSection } from "./workspace";

export const metadata: Metadata = { title: "Settings · TRiage" };

export default async function SettingsPage() {
  await connection();
  const me = await getMe();
  if (!me?.workspace) redirect("/app/changes");
  const ws = me.workspace;
  const [tokens, keys, usage, calendar, channels] = await Promise.all([
    can(me, "tokens:manage") ? apiJson<{ tokens: TokenRow[]; scopes: string[] }>("/v1/tokens") : undefined,
    can(me, "keys:manage") && !ws.demo
      ? apiJson<{ keys: Array<{ provider: string; last4: string; addedAt: string }>; providers: string[] }>(
          "/v1/provider-keys",
        )
      : undefined,
    can(me, "reviews:read") ? apiJson<Usage>("/v1/usage") : undefined,
    can(me, "releases:read") ? apiJson<CalendarView>("/v1/calendar") : undefined,
    can(me, "workspaces:manage") ? apiJson<IntegrationsView>("/v1/integrations") : undefined,
  ]);
  const person = me.user && !me.user.anonymous;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <WorkspaceSection
        ws={ws}
        usage={usage}
        admin={can(me, "workspaces:manage")}
        role={me.persona ? `${me.persona.name} (${me.role})` : me.role}
      />
      {tokens ? <TokensSection tokens={tokens.tokens} scopes={tokens.scopes} /> : null}
      {keys ? <KeysSection keys={keys.keys} providers={keys.providers} /> : null}
      {person ? <MembersSection admin={me.role === "admin"} selfId={me.user?.id} /> : null}
      {person ? <SecuritySection /> : null}
      {calendar ? <CalendarSection calendar={calendar} canEdit={can(me, "releases:write")} /> : null}
      {channels ? <ApprovalChannels view={channels} ws={ws} /> : null}
      {can(me, "changes:write") ? (
        <Link className="text-accent-text underline" href="/app/settings/charm">
          ChaRM migration and ticket sync
        </Link>
      ) : null}
      {ws.plan === "enterprise" && !ws.demo && can(me, "workspaces:manage") ? <BridgeSettings /> : null}
      <IntegrationsSection plan={ws.plan} demo={ws.demo} />
    </div>
  );
}
