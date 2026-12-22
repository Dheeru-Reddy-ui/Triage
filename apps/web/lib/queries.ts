"use client";

import { type QueryClient, useQueries, useQuery } from "@tanstack/react-query";
import { ApiError, api } from "./client-api";
import type {
  BusinessChange,
  ChangeDetail,
  ChangeList,
  CleanCoreChange,
  CleanCoreChanges,
  CleanCoreLevel,
  CleanCorePackage,
  CleanCoreSystem,
  CleanCoreTrend,
  Dashboard,
  IflowDetail,
  IntegrationOverview,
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
  cleanCore: (system?: string) => ["clean-core", system ?? ""] as const,
  cleanCoreTrend: (system?: string, pkg?: string) => ["clean-core-trend", system ?? "", pkg ?? ""] as const,
  cleanCorePackage: (system: string, pkg: string) => ["clean-core-package", system, pkg] as const,
  changeCleanCore: (id: string, target?: string) => ["change-clean-core", id, target ?? ""] as const,
  cleanCoreLevels: (target: string, ids: string[]) => ["clean-core-levels", target, ids.join(",")] as const,
  integration: (target?: string) => ["integration", target ?? ""] as const,
  iflow: (id: string, target?: string) => ["integration", "iflow", id, target ?? ""] as const,
  businessChange: (change: string, target?: string) =>
    ["integration", "business-change", change, target ?? ""] as const,
};

/**
 * Clean-core reads answer 503 while a system's code loads (ask again shortly) or when the
 * Cloudification Repository isn't loaded (no point asking again).
 */
const loading = (e: unknown) => e instanceof ApiError && e.status === 503 && e.code === "loading";
const retryLoading = (n: number, e: Error) => (loading(e) ? n < 20 : n < 2);
const retryDelay = (n: number, e: Error) => (loading(e) ? 3000 : Math.min(1000 * 2 ** n, 8000));
export const noCatalog = (e: unknown) => e instanceof ApiError && e.code === "no_catalog";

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
    queryFn: async () => {
      const list = await api<ChangeList>(`/changes${qs({ target })}`);
      if (!Array.isArray(list?.changes) || !Array.isArray(list.systems) || typeof list.target !== "string")
        throw new ApiError("Incomplete change list", 502, "invalid_response");
      return list;
    },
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

export function useCleanCore(system?: string, initialData?: CleanCoreSystem) {
  return useQuery({
    queryKey: keys.cleanCore(system),
    queryFn: () => api<CleanCoreSystem>(`/clean-core${qs({ system })}`),
    initialData,
    staleTime: 60_000,
    retry: retryLoading,
    retryDelay,
  });
}

/** The trend, asked for again every few seconds while TRiage grades the system's history. */
export function useCleanCoreTrend(system?: string, pkg?: string) {
  return useQuery({
    queryKey: keys.cleanCoreTrend(system, pkg),
    queryFn: () => api<CleanCoreTrend>(`/clean-core/trend${qs({ system, package: pkg })}`),
    staleTime: (q) => (q.state.data?.status === "ready" ? 300_000 : 0),
    refetchInterval: (q) => (q.state.data?.status === "pending" ? 2000 : false),
    retry: retryLoading,
    retryDelay,
  });
}

export function useCleanCorePackage(system: string, pkg: string | undefined) {
  return useQuery({
    queryKey: keys.cleanCorePackage(system, pkg ?? ""),
    queryFn: () =>
      api<CleanCorePackage>(`/packages/${encodeURIComponent(pkg ?? "")}/clean-core${qs({ system })}`),
    enabled: Boolean(pkg),
    staleTime: 60_000,
    retry: retryLoading,
    retryDelay,
  });
}

export function useChangeCleanCore(id: string, target?: string, enabled = true) {
  return useQuery({
    queryKey: keys.changeCleanCore(id, target),
    queryFn: () => api<CleanCoreChange>(`/changes/${encodeURIComponent(id)}/clean-core${qs({ target })}`),
    enabled,
    staleTime: 60_000,
    retry: retryLoading,
    retryDelay,
  });
}

/** Levels for the rows on screen: one read per chunk of the list, cached as the list scrolls. */
export function useCleanCoreLevels(target: string | undefined, chunks: string[][]) {
  const results = useQueries({
    queries: chunks.map((ids) => ({
      queryKey: keys.cleanCoreLevels(target ?? "", ids),
      queryFn: () => api<CleanCoreChanges>(`/clean-core/changes${qs({ target, ids: ids.join(",") })}`),
      enabled: Boolean(target) && ids.length > 0,
      staleTime: 300_000,
      retry: retryLoading,
      retryDelay,
    })),
  });
  const levels = new Map<string, CleanCoreLevel | null>();
  let unavailable = false;
  for (const r of results) {
    for (const l of r.data?.levels ?? []) levels.set(l.id, l.level);
    if (noCatalog(r.error)) unavailable = true;
  }
  return { levels, unavailable };
}

export function useIntegration(target?: string, initialData?: IntegrationOverview) {
  return useQuery({
    queryKey: keys.integration(target),
    queryFn: () => api<IntegrationOverview>(`/integration${qs({ target })}`),
    initialData,
    staleTime: 30_000,
  });
}

export function useIflow(id: string, target?: string, initialData?: IflowDetail) {
  return useQuery({
    queryKey: keys.iflow(id, target),
    queryFn: () => api<IflowDetail>(`/integration/iflows/${encodeURIComponent(id)}${qs({ target })}`),
    initialData,
  });
}

/** The business change a change belongs to; null when it is its ticket's only change. */
export function useBusinessChange(change: string, target?: string) {
  return useQuery({
    queryKey: keys.businessChange(change, target),
    queryFn: async () => {
      try {
        return await api<BusinessChange>(
          `/changes/${encodeURIComponent(change)}/business-change${qs({ target })}`,
        );
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    staleTime: 30_000,
  });
}

/** After a parameter changes, every integration decision and business change is stale. */
export function invalidateIntegration(client: QueryClient) {
  void client.invalidateQueries({ queryKey: ["integration"] });
}
