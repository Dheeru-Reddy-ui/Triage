import type { Metadata } from "next";
import { connection } from "next/server";
import { AuthShell } from "@/components/auth-shell";
import { safeNext } from "@/lib/me";
import { apiJson } from "@/lib/server-api";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in · TRiage" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  await connection();
  const { next } = await searchParams;
  const target = safeNext(next);
  const meta = await apiJson<{ signIn?: { github: boolean; google: boolean } }>("/v1/meta");
  return (
    <AuthShell
      title="Sign in"
      footer={
        <>
          New here?{" "}
          <a className="text-accent-text underline" href={`/sign-up?next=${encodeURIComponent(target)}`}>
            Create an account
          </a>{" "}
          or{" "}
          <a className="text-accent-text underline" href="/demo">
            try the demo
          </a>
          .
        </>
      }
    >
      <SignInForm next={target} social={meta?.signIn ?? { github: false, google: false }} />
    </AuthShell>
  );
}
