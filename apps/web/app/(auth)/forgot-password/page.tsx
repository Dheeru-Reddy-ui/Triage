import type { Metadata } from "next";
import { connection } from "next/server";
import { AuthShell } from "@/components/auth-shell";
import { apiJson } from "@/lib/server-api";
import { ForgotForm } from "./forgot-form";

export const metadata: Metadata = { title: "Forgot your password · TRiage" };

export default async function ForgotPasswordPage() {
  await connection();
  const meta = await apiJson<{ signIn?: { passwordReset?: boolean } }>("/v1/meta");
  const canEmail = meta?.signIn?.passwordReset;
  return (
    <AuthShell
      title="Forgot your password?"
      description={canEmail ? "Enter your email address to get a link for choosing a new one." : undefined}
      footer={
        <a className="text-accent-text underline" href="/sign-in">
          Back to sign in
        </a>
      }
    >
      {canEmail ? (
        <ForgotForm />
      ) : (
        <p className="text-sm">This server can't send email. Ask whoever runs it to set up SMTP.</p>
      )}
    </AuthShell>
  );
}
