"use client";

import { passkeyClient } from "@better-auth/passkey/client";
import { anonymousClient, organizationClient, twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/** Better Auth in the browser, on this origin's /api/auth (rewritten to the API). */
export const authClient = createAuthClient({
  plugins: [
    organizationClient({ teams: { enabled: true } }),
    twoFactorClient(),
    passkeyClient(),
    anonymousClient(),
  ],
});

/** Better Auth's client calls return { data, error }; this turns an error into a thrown message. */
export async function must<T>(
  p: Promise<{ data: T | null; error: { message?: string; status?: number } | null }>,
): Promise<T> {
  const r = await p;
  if (r.error) throw new Error(r.error.message || `request failed (${r.error.status ?? "?"})`);
  return r.data as T;
}
