/**
 * Accounts (plan P6): Better Auth 1.7 with email and password, GitHub and Google when configured,
 * passkeys, TOTP, organizations with teams and invitations, the six roles, and anonymous sessions for
 * demo visitors. Runs in the API under /api/auth; the web app reaches it through a rewrite, so the
 * session cookie is first-party.
 */
import { passkey } from "@better-auth/passkey";
import { type Db, schema } from "@triage/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { anonymous } from "better-auth/plugins/anonymous";
import { organization } from "better-auth/plugins/organization";
import { twoFactor } from "better-auth/plugins/two-factor";
import { ac, roles } from "./access";
import { DEMO, PLANS } from "./plans";
import { createWorkspace, membershipsOf, planOf, seatsUsed, setPlan } from "./workspaces";

export interface AuthOptions {
  db: Db;
  /** AUTH_SECRET: signs sessions and encrypts TOTP secrets. */
  secret: string;
  /** The public URL browsers use (TRIAGE_PUBLIC_URL). Passkeys are bound to its host. */
  baseURL: string;
  trustedOrigins?: string[];
  github?: { clientId: string; clientSecret: string } | undefined;
  google?: { clientId: string; clientSecret: string } | undefined;
  /** Sends password-reset, invitation and verification links (accountMailer). */
  sendLink?: (to: string, url: string, purpose: "reset" | "invitation" | "verify") => Promise<void>;
  /** Tests turn Better Auth's own per-address limits off. */
  rateLimit?: boolean;
}

const metadataOf = (m: unknown): Record<string, unknown> => {
  if (m && typeof m === "object") return m as Record<string, unknown>;
  if (typeof m === "string")
    try {
      return JSON.parse(m) as Record<string, unknown>;
    } catch {
      return {};
    }
  return {};
};

/** The header the API puts the client's address in before handing a request to Better Auth. */
export const CLIENT_ADDRESS_HEADER = "x-triage-client-address";

export function createAuth(o: AuthOptions) {
  const site = new URL(o.baseURL);
  return betterAuth({
    appName: "TRiage",
    baseURL: o.baseURL,
    basePath: "/api/auth",
    secret: o.secret,
    trustedOrigins: o.trustedOrigins ?? [site.origin],
    database: drizzleAdapter(o.db, { provider: "pg", schema: schema.authModels }),
    advanced: {
      database: { generateId: "uuid" },
      // The API sets this from the connection and its trusted proxies (never the client's own header),
      // so the sign-in limits can't be dodged with a made-up X-Forwarded-For.
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
      cookiePrefix: "triage",
      useSecureCookies: site.protocol === "https:",
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      autoSignIn: true,
      // The product metric is a first review within 3 minutes of signing up (B.1): no email round trip.
      requireEmailVerification: false,
      // Whoever knew the old password is signed out.
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await o.sendLink?.(user.email, url, "reset");
      },
    },
    emailVerification: {
      sendOnSignUp: false,
      sendVerificationEmail: async ({ user, url }) => {
        await o.sendLink?.(user.email, url, "verify");
      },
    },
    socialProviders: {
      ...(o.github ? { github: o.github } : {}),
      ...(o.google ? { google: o.google } : {}),
    },
    session: { expiresIn: 7 * 24 * 3600, updateAge: 24 * 3600 },
    rateLimit: {
      enabled: o.rateLimit ?? true,
      window: 60,
      max: 100,
      // Each demo visitor costs a workspace and up to 3 live AI runs: a few per address an hour.
      customRules: {
        "/sign-in/anonymous": { window: 3600, max: 10 },
        "/request-password-reset": { window: 900, max: 5 },
      },
    },
    plugins: [
      organization({
        ac,
        roles,
        creatorRole: "admin",
        teams: { enabled: true },
        allowUserToCreateOrganization: true,
        membershipLimit: async (_user, org) =>
          PLANS[await planOf(o.db, org.id)].seats ?? Number.MAX_SAFE_INTEGER,
        sendInvitationEmail: async (data) => {
          await o.sendLink?.(data.email, `${site.origin}/invite/${data.id}`, "invitation");
        },
        organizationHooks: {
          // A visitor (anonymous session) gets exactly one organization, and it's a demo; nobody else can
          // make one a demo.
          beforeCreateOrganization: async ({ organization: org, user }) => {
            const { demo: _demo, ...meta } = metadataOf(org.metadata);
            if (user.isAnonymous) {
              if ((await membershipsOf(o.db, user.id)).length > 0)
                throw new APIError("FORBIDDEN", { message: "A demo visitor gets one demo workspace." });
              return { data: { ...org, metadata: { ...meta, demo: true } } };
            }
            return { data: { ...org, metadata: meta } };
          },
          // Every organization starts on the free plan with one workspace; a demo's expires (P6).
          afterCreateOrganization: async ({ organization: org }) => {
            const demo = metadataOf(org.metadata).demo === true;
            await setPlan(o.db, org.id, "free");
            await createWorkspace(o.db, {
              organizationId: org.id,
              name: demo ? "Demo" : "Main",
              demo,
              expiresAt: demo ? new Date(Date.now() + DEMO.ttlHours * 3_600_000) : null,
            });
          },
          beforeCreateInvitation: async ({ organization: org }) => {
            if (metadataOf(org.metadata).demo === true)
              throw new APIError("FORBIDDEN", { message: "Demo workspaces can't invite people." });
            const plan = await planOf(o.db, org.id);
            const seats = PLANS[plan].seats;
            if (seats !== null && (await seatsUsed(o.db, org.id)) >= seats)
              throw new APIError("FORBIDDEN", {
                message: `The ${plan} plan has ${seats} seats, counting pending invitations, and they're all taken.`,
              });
          },
        },
      }),
      twoFactor({ issuer: "TRiage" }),
      passkey({ rpID: site.hostname, rpName: "TRiage", origin: site.origin }),
      anonymous({ emailDomainName: "demo.triage.invalid" }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
