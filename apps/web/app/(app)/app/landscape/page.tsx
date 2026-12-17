import type { Metadata } from "next";
import { connection } from "next/server";
import { apiJson } from "@/lib/server-api";
import type { LandscapeView as Landscape } from "@/lib/types";
import { LandscapeView } from "./landscape-view";

export const metadata: Metadata = { title: "Landscape · TRiage" };

export default async function LandscapePage() {
  await connection();
  const initial = await apiJson<Landscape>("/v1/landscape");
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Landscape</h1>
        <p className="text-sm text-ink-muted">
          The systems, the routes transports take between them, and where a system has drifted from its route.
        </p>
      </div>
      <LandscapeView initial={initial} />
    </div>
  );
}
