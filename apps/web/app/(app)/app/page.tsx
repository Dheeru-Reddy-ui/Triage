import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { apiJson } from "@/lib/server-api";
import type { Dashboard } from "@/lib/types";
import { DashboardView } from "./dashboard-view";

export const metadata: Metadata = { title: "Dashboard · TRiage" };

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ target?: string; days?: string }>;
}) {
  await connection();
  const { target, days } = await searchParams;
  const q = new URLSearchParams();
  if (target) q.set("target", target);
  if (days) q.set("days", days);
  // Rendered on the server for a fast first paint; the client keeps it fresh from there.
  const initial = await apiJson<Dashboard>(`/v1/dashboard${q.size ? `?${q}` : ""}`);
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6 md:px-6 md:py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
      <Suspense>
        <DashboardView initial={initial} />
      </Suspense>
    </div>
  );
}
