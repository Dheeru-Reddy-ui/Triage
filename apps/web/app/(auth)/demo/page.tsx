import type { Metadata } from "next";
import { AuthShell } from "@/components/auth-shell";
import { safeNext } from "@/lib/me";
import { DemoStart } from "./demo-start";

export const metadata: Metadata = { title: "Demo · TRiage" };

const PERSONAS = new Set(["priya", "meera", "arjun", "sara", "daniel", "kiran"]);

export default async function DemoPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; persona?: string }>;
}) {
  const { next, persona } = await searchParams;
  return (
    <AuthShell
      title="Your own demo workspace"
      description="No account needed. It lives for 24 hours, and lets you switch to anyone in the release story."
    >
      <DemoStart
        next={safeNext(next, "/app/changes/K4DK900231?target=K4P")}
        persona={persona && PERSONAS.has(persona) ? persona : "priya"}
      />
    </AuthShell>
  );
}
