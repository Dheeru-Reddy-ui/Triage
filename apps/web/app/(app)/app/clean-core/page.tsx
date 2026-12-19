import type { Metadata } from "next";
import { connection } from "next/server";
import { apiJson } from "@/lib/server-api";
import type { CleanCoreSystem } from "@/lib/types";
import { CleanCoreView } from "./clean-core-view";

export const metadata: Metadata = { title: "Clean core · TRiage" };

export default async function CleanCorePage({
  searchParams,
}: {
  searchParams: Promise<{ system?: string }>;
}) {
  await connection();
  const { system } = await searchParams;
  const sid = system?.toUpperCase();
  // The first read of a system's code can take a while after the API starts: the screen asks again.
  const initial = await apiJson<CleanCoreSystem>(
    `/v1/clean-core${sid ? `?system=${encodeURIComponent(sid)}` : ""}`,
  );
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Clean core</h1>
        <p className="max-w-3xl text-sm text-ink-muted">
          How far custom code is from SAP&apos;s clean core. Every SAP object the code uses gets a level from
          SAP&apos;s Cloudification Repository: A for released APIs, B for classic APIs, C for internal SAP
          objects, D for objects not to use and for writes to SAP tables. An object takes its worst use&apos;s
          level, a package its worst object&apos;s.
        </p>
      </div>
      <CleanCoreView initial={initial} system={sid} />
    </div>
  );
}
