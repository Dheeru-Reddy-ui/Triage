import type { Metadata } from "next";
import { connection } from "next/server";
import { BridgeResults } from "@/components/bridge";
import { Report } from "@/components/eval-report";
import { fetchEvalReport } from "@/lib/evals";

export const metadata: Metadata = { title: "Evals · TRiage" };

/** The eval report inside the app (I.4 screen 8); the same report is public at /evals. */
export default async function AppEvalsPage({ searchParams }: { searchParams: Promise<{ review?: string }> }) {
  const { review } = await searchParams;
  await connection();
  const report = await fetchEvalReport();
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Evals</h1>
        <p className="text-sm text-ink-muted">
          How well the gate and the AI reviewer do on the golden set, measured on every change to the code.
          The same report is public at{" "}
          <a href="/evals" className="text-accent-text underline">
            /evals
          </a>
          .
        </p>
      </div>
      {typeof review === "string" && /^[a-f0-9-]{36}$/.test(review) ? (
        <BridgeResults review={review} />
      ) : null}
      {report ? (
        <Report r={report} />
      ) : (
        <p className="text-sm text-ink-muted">
          No eval report: the TRiage API is not reachable, or nothing was published yet (pnpm evals:publish).
        </p>
      )}
      {typeof review === "string" && /^[a-f0-9-]{36}$/.test(review) ? null : <BridgeResults />}
    </div>
  );
}
