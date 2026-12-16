import type { Metadata } from "next";
import { AuthShell } from "@/components/auth-shell";
import { safeNext } from "@/lib/me";
import { SignUpForm } from "./sign-up-form";

export const metadata: Metadata = { title: "Create an account · TRiage" };

export default async function SignUpPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const target = safeNext(next);
  return (
    <AuthShell
      title="Create your account"
      description="Free for 3 people. Deterministic reviews are unlimited; AI reviews run on free models."
      footer={
        <>
          Already have an account?{" "}
          <a className="text-accent-text underline" href={`/sign-in?next=${encodeURIComponent(target)}`}>
            Sign in
          </a>
        </>
      }
    >
      <SignUpForm next={target} invited={target.startsWith("/invite/")} />
    </AuthShell>
  );
}
