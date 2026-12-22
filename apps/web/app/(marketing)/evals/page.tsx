import type { Metadata } from "next";
import { connection } from "next/server";
import { Report } from "@/components/eval-report";
import { fetchEvalReport } from "@/lib/evals";

export const metadata: Metadata = { title: "Evals · TRiage" };

/** The public eval report: anyone can see how TRiage measures itself. */
export default async function EvalsPage() {
  await connection();
  const report = await fetchEvalReport();
  const h = report?.heldout;
  const pct = (x: number | null) => (x === null ? "N/A" : (100 * x).toFixed(1) + "%");
  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Evals</h1>
      {h ? (
        <section className="space-y-4 rounded-lg border border-border bg-surface p-5">
          <h2 className="text-xl font-semibold">Held-out evaluation · {h.metrics.cases} cases</h2>
          <p>
            These labels were sealed before engine development. The same team wrote the cases and the engine.
            This measures performance on fixed labels, not independent customer data.
          </p>
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th>Measure</th>
                <th>Cases</th>
                <th>Rate</th>
                <th>95% interval</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ["Decision accuracy", h.metrics.decisionAccuracy],
                  ["Blocker recall", h.metrics.blockerRecall],
                  ["False blocks", h.metrics.falseBlockRate],
                  ["Exact line", h.metrics.exactLine],
                ] as const
              ).map(([name, v]) => (
                <tr key={name} className="border-t border-border">
                  <th className="py-2">{name}</th>
                  <td>
                    {v.k}/{v.n}
                  </td>
                  <td>{pct(v.value)}</td>
                  <td>
                    {pct(v.low)} – {pct(v.high)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            The gate missed one required block on a data dictionary change. Blocker recall fell below the
            99.5% launch target.
          </p>
          <p className="text-sm">
            Scored {h.openedAt.slice(0, 10)} against commit {h.commit.slice(0, 12)}.
          </p>
          <details>
            <summary className="cursor-pointer">Cases with unmet expectations ({h.misses.length})</summary>
            {h.misses.map((m) => (
              <p key={m.id}>
                {m.id} · {m.category} · expected {m.expected}, received {m.predicted}. Missing findings{" "}
                {m.missing}, forbidden findings {m.forbidden}.{m.error ? " Execution failed." : ""}
              </p>
            ))}
          </details>
        </section>
      ) : null}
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
