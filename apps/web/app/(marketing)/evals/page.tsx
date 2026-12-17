import type { Metadata } from "next";
import { connection } from "next/server";
import { Report } from "@/components/eval-report";
import { fetchEvalReport } from "@/lib/evals";

export const metadata: Metadata = { title: "Evals · TRiage" };

/** The public eval report: anyone can see how TRiage measures itself. */
export default async function EvalsPage() {
  await connection();
  const report = await fetchEvalReport();
  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Evals</h1>
      {report ? (
        <Report r={report} />
      ) : (
        <p className="text-sm text-ink-muted">
          No eval report: the TRiage API is not reachable, or nothing was published yet (pnpm evals:publish).
        </p>
      )}
    </main>
  );
}
