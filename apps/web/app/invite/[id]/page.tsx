import type { Metadata } from "next";
import { connection } from "next/server";
import { AuthShell } from "@/components/auth-shell";
import { getMe } from "@/lib/server-api";
import { AcceptInvitation } from "./accept";

export const metadata: Metadata = { title: "Invitation · TRiage" };

export default async function InvitePage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  const me = await getMe();
  const signedIn = Boolean(me?.user && !me.user.anonymous);
  return (
    <AuthShell title="Join your team on TRiage" description="You've been invited to an organization.">
      <AcceptInvitation id={id} signedIn={signedIn} />
    </AuthShell>
  );
}
