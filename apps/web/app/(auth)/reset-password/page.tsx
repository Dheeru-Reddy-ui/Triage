import type { Metadata } from "next";
import { AuthShell } from "@/components/auth-shell";
import { ResetForm } from "./reset-form";

export const metadata: Metadata = { title: "Choose a new password · TRiage", referrer: "no-referrer" };

/** The emailed link goes through the API, which adds a token here, or an error for an old link. */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[]; error?: string | string[] }>;
}) {
  const { token, error } = await searchParams;
  const usable = typeof token === "string" && token !== "" && !error;
  return (
    <AuthShell
      title="Choose a new password"
      description={usable ? "You'll be signed out everywhere else." : undefined}
      footer={
        <a className="text-accent-text underline" href="/sign-in">
          Back to sign in
        </a>
      }
    >
      {usable ? (
        <ResetForm token={token} />
      ) : (
        <p className="text-sm">
          This link has expired or was already used.{" "}
          <a className="text-accent-text underline" href="/forgot-password">
            Get a new one
          </a>
          .
        </p>
      )}
    </AuthShell>
  );
}
