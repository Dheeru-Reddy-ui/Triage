"use client";

import { type QueryClient, useQuery } from "@tanstack/react-query";
import { api } from "./client-api";
import type {
  ChangeDetail,
  ChangeList,
  Dashboard,
  LandscapeView,
  ProposalAnswer,
  ReleaseDetail,
  ReleasePreview,
  ReviewSummary,
} from "./types";

/**
 * The screens' reads, through TanStack Query (I.5): cached per workspace session, refetched when a
 * live event says the data changed (components/live-events.tsx).
 */

const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const keys = {
  dashboard: (target?: string, days?: number) => ["dashboard", target ?? "", days ?? 90] as const,
  changes: (target?: string) => ["changes", target ?? ""] as const,
  change: (id: string, target?: string) => ["change", id, target ?? ""] as const,
  landscape: () => ["landscape"] as const,
  release: (target: string, changes: string[]) => ["release-preview", target, changes.join(",")] as const,
  reviews: () => ["reviews"] as const,
  releaseDetail: (id: string) => ["release", id] as const,
  proposal: () => ["release-proposal"] as const,
};

export function useDashboard(target?: string, days?: number, initialData?: Dashboard) {
  return useQuery({
    queryKey: keys.dashboard(target, days),
    queryFn: () => api<Dashboard>(`/dashboard${qs({ target, days })}`),
    initialData,
  });
}

export function useChanges(target?: string, enabled = true) {
  return useQuery({
    queryKey: keys.changes(target),
    queryFn: () => api<ChangeList>(`/changes${qs({ target })}`),
    staleTime: 60_000,
    enabled,
  });
}

export function useChange(id: string, target?: string, initialData?: ChangeDetail) {
  return useQuery({
    queryKey: keys.change(id, target),
    queryFn: () => api<ChangeDetail>(`/changes/${encodeURIComponent(id)}${qs({ target })}`),
    initialData,
  });
}

export function useLandscape(initialData?: LandscapeView) {
  return useQuery({
    queryKey: keys.landscape(),
    queryFn: () => api<LandscapeView>("/landscape"),
    initialData,
    staleTime: 60_000,
  });
}

export function useReleasePreview(target: string, changes: string[], initialData?: ReleasePreview) {
  return useQuery({
    queryKey: keys.release(target, changes),
    queryFn: () => api<ReleasePreview>(`/release-preview${qs({ target, changes: changes.join(",") })}`),
    enabled: changes.length > 0,
    initialData,
  });
}

export function useReviews() {
  return useQuery({
    queryKey: keys.reviews(),
    queryFn: () => api<{ reviews: ReviewSummary[] }>("/reviews?limit=100"),
  });
}

/** After a review finishes, everything that shows a latest decision is stale. */
export function invalidateReviewed(client: QueryClient, change?: string) {
  for (const k of ["dashboard", "changes", "reviews", "release-preview"])
    void client.invalidateQueries({ queryKey: [k] });
  if (change) void client.invalidateQueries({ queryKey: ["change", change] });
}

export function useRelease(id: string, initialData?: ReleaseDetail) {
  return useQuery({
    queryKey: keys.releaseDetail(id),
    queryFn: () => api<ReleaseDetail>(`/releases/${encodeURIComponent(id)}`),
    initialData,
  });
}

/** The autopilot's proposal, asked for again every few seconds while TRiage still simulates it. */
export function useProposal(initialData?: ProposalAnswer) {
  return useQuery({
    queryKey: keys.proposal(),
    queryFn: () => api<ProposalAnswer>("/releases/proposal"),
    initialData,
    staleTime: (q) => (q.state.data?.status === "ready" ? 60_000 : 0),
    refetchInterval: (q) =>
      q.state.data?.status === "preparing" ? Math.max(2, q.state.data.retryAfter) * 1000 : false,
  });
}
