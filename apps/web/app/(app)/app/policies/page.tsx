import { Badge, EmptyState, Panel } from "@triage/ui";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { LocalTime } from "@/components/local-time";
import { can } from "@/lib/me";
import { apiJson, getMe } from "@/lib/server-api";
import type { PolicyBacktest, PolicyDecisionRow, PolicyPack } from "@/lib/types";
import { PolicyWorkbench } from "./workbench";

export const metadata: Metadata = { title: "Release policy · TRiage" };

const MODE_TONE: Record<string, "block" | "warn" | "neutral"> = {
  deny: "block",
  warn: "warn",
  off: "neutral",
};
const POINT: Record<string, string> = { approve: "Approval", override: "Override", deploy: "Deploy" };

/**
 * The release policy (plan P9, ADR-025): the Rego pack every release is checked against at its
 * approvals, overrides and deploys, its controls and what each does when it fires, the editor, and
 * the decisions it made. Everyone in the workspace reads it; admins change it.
 */
export default async function PoliciesPage() {
  await connection();
  const me = await getMe();
  const [pack, decisions, backtests] = await Promise.all([
    apiJson<PolicyPack>("/v1/policies"),
    apiJson<{ decisions: PolicyDecisionRow[] }>("/v1/policies/decisions?limit=25"),
    apiJson<{ backtests: PolicyBacktest[] }>("/v1/policies/backtests"),
  ]);
  if (!pack)
    return (
      <div className="mx-auto max-w-3xl px-4 py-10">
        <EmptyState title="The release policy didn't load">Reload the page to try again.</EmptyState>
      </div>
    );
  const controls = Object.entries(pack.controls);
  const recent = decisions?.decisions ?? [];
  const runs = backtests?.backtests ?? [];

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Release policy</h1>
        <p className="max-w-3xl text-sm text-ink-muted">
          Rego, checked at every approval, override and deploy: separation of duties, freeze windows,
          signatures, test evidence, urgent fixes and more. Each control denies, warns or is off; the
          configuration below says which. Every decision is recorded with the input it saw and the pack that
          made it.
        </p>
        <p className="font-mono text-xs text-ink-subtle">
          Pack {pack.hash ? `${pack.hash.slice(0, 16)}…` : "unavailable"}
          {pack.problem ? ` · ${pack.problem}` : ""}
        </p>
      </div>

      {controls.length > 0 ? (
        <section aria-label="Controls" className="flex flex-wrap gap-2">
          {controls.map(([control, mode]) => (
            <span
              key={control}
              className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-xs"
            >
              <span className="font-mono">{control}</span>
              <Badge tone={MODE_TONE[mode] ?? "neutral"}>{mode}</Badge>
            </span>
          ))}
        </section>
      ) : null}

      <PolicyWorkbench pack={pack} canWrite={can(me ?? undefined, "policies:write")} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel id="decisions" title="Recent decisions">
          {recent.length === 0 ? (
            <p className="text-sm text-ink-muted">The policy hasn't decided anything yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border text-sm">
              {recent.map((d) => (
                <li key={d.id} className="flex flex-col gap-1 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={d.allow ? "pass" : "block"}>{d.allow ? "Allowed" : "Denied"}</Badge>
                    <span>
                      {POINT[d.point] ?? d.point}
                      {d.stageId ? ` at ${d.stageId}` : ""} for {d.actor ?? "someone"}
                    </span>
                    {d.releaseId ? (
                      <Link
                        href={`/app/releases/${d.releaseId}`}
                        className="text-accent-text hover:underline"
                      >
                        release
                      </Link>
                    ) : null}
                    <LocalTime iso={d.createdAt} className="ml-auto text-xs text-ink-subtle" />
                  </div>
                  {[...d.deny, ...d.warn].length > 0 ? (
                    <ul className="flex flex-col gap-0.5 pl-1 text-xs">
                      {d.deny.map((f) => (
                        <li key={`d-${f.control}-${f.rule}-${f.message}`} className="text-block">
                          {f.control}: {f.message}
                        </li>
                      ))}
                      {d.warn.map((f) => (
                        <li key={`w-${f.control}-${f.rule}-${f.message}`} className="text-warn">
                          {f.control} (warning): {f.message}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel id="backtests" title="Backtests">
          {runs.length === 0 ? (
            <p className="text-sm text-ink-muted">
              None yet. A backtest replays the last 90 days' decisions with a draft in place.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-border text-sm">
              {runs.map((b) => (
                <li key={b.id} className="flex flex-col gap-0.5 py-2">
                  <span>
                    {b.decisions} decisions: {b.newlyDenied} newly denied, {b.newlyAllowed} newly allowed
                  </span>
                  <span className="text-xs text-ink-muted">
                    {b.createdBy ?? "someone"} · {b.durationMs} ms ·{" "}
                    {b.createdAt ? <LocalTime iso={b.createdAt} /> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
