/**
 * Plans and quotas (B.4, D.8). No payment integration: limits are enforced in code. Deterministic
 * reviews are never limited. AI reviews on TRiage's shared key are counted per workspace per UTC day;
 * a workspace with its own (BYOK) keys runs on its own provider quota instead.
 */
export type Plan = "free" | "team" | "enterprise";
export type Feature = "slack" | "teams" | "policies" | "webhooks" | "sso" | "bridge" | "rekor";

export interface PlanLimits {
  /** Members plus pending invitations; null is unlimited. */
  seats: number | null;
  /** AI reviews per workspace per UTC day on the shared key. */
  sharedAiReviewsPerDay: number;
  features: readonly Feature[];
}

export const PLANS: Record<Plan, PlanLimits> = {
  free: { seats: 3, sharedAiReviewsPerDay: 20, features: [] },
  // B.4 gives only the free plan's AI limit; these two are TRiage's choice (docs/build-log.md, P6).
  team: { seats: null, sharedAiReviewsPerDay: 100, features: ["slack", "teams", "policies", "webhooks"] },
  enterprise: {
    seats: null,
    sharedAiReviewsPerDay: 500,
    features: ["slack", "teams", "policies", "webhooks", "sso", "bridge", "rekor"],
  },
};

/** Demo workspaces: live AI re-runs per visitor per day (D.8), and how long the workspace lives. */
export const DEMO = { aiReviewsPerDay: 3, ttlHours: 24 } as const;

export const isPlan = (p: string): p is Plan => p in PLANS;
export const hasFeature = (plan: Plan, f: Feature) => PLANS[plan].features.includes(f);

/** The next UTC midnight: when daily quotas reset. */
export function nextUtcMidnight(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}
export function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
