import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AuthShell } from "@/components/auth-shell";
import { getMe } from "@/lib/server-api";
import { OnboardingForm } from "./onboarding-form";

export const metadata: Metadata = { title: "Your organization · TRiage" };

export default async function OnboardingPage() {
  await connection();
  const me = await getMe();
  if (me === null) redirect("/sign-in?next=/onboarding");
  if (me?.workspace) redirect("/app/changes");
  return (
    <AuthShell
      title="Name your organization"
      description="It holds your workspace, members and API tokens. Invitations wait for you in the meantime, too."
    >
      <OnboardingForm />
    </AuthShell>
  );
}
