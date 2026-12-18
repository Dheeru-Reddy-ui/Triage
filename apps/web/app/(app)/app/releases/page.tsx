import { Badge, buttonVariants, EmptyState, Panel } from "@triage/ui";
import { ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { LocalTime } from "@/components/local-time";
import { can } from "@/lib/me";
import { DEMO_RELEASE } from "@/lib/nav";
import { RELEASE_STATUS, roleName, STAGE_STATUS } from "@/lib/releases";
import { apiJson, getMe } from "@/lib/server-api";
import type { ApprovalAsk, ProposalAnswer, ReleaseRow } from "@/lib/types";
import { AutopilotCard } from "./autopilot-card";

export const metadata: Metadata = { title: "Releases · TRiage" };

/**
 * Releases (I.4 screen 5): what waits for you, the autopilot's bundle for the next change window, and
 * every release with where it stands. Each one is a durable workflow (P8): stages, approvals, the
 * window, deploy, checks and rollback.
 */
export default async function ReleasesPage() {
  await connection();
  const me = await getMe();
  const [list, inbox, proposal] = await Promise.all([
    apiJson<{ releases: ReleaseRow[] }>("/v1/releases"),
    apiJson<{ approvals: ApprovalAsk[] }>("/v1/approvals"),
    // Answers within seconds: 202 while the simulation runs, which the card asks again for.
    apiJson<ProposalAnswer>("/v1/releases/proposal", 10_000),
  ]);
  const releases = list?.releases ?? [];
  const asks = inbox?.approvals ?? [];
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Releases</h1>
          <p className="text-sm text-ink-muted">
            Each release reviews, plans and simulates its changes, waits for its approvals and a change
            window, deploys, checks, and rolls back what it deployed if a step fails.
          </p>
        </div>
        <Link
          href={`/app/releases/next?changes=${DEMO_RELEASE.join(",")}`}
          className={buttonVariants({ variant: "secondary", size: "sm" })}
        >
          Plan a release
        </Link>
      </div>

      {asks.length > 0 ? (
        <Panel id="waiting-for-you" title={`Waiting for you (${asks.length})`}>
          <ul className="flex flex-col divide-y divide-border text-sm">
            {asks.map((a) => (
              <li
                key={`${a.releaseId}-${a.stageId}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
              >
                <Link
                  href={`/app/releases/${a.releaseId}`}
                  className="font-medium text-accent-text hover:underline"
                >
                  {a.releaseName}
                </Link>
                <span className="text-ink-muted">
                  {a.afterDeploy ? "Review after deploy" : "Approval"} as {roleName(a.role)}
                </span>
                {a.kind === "urgent" ? <Badge tone="warn">Urgent fix</Badge> : null}
                {a.escalations > 0 ? <Badge tone="block">Escalated</Badge> : null}
                <span className="ml-auto text-xs text-ink-subtle">
                  Due <LocalTime iso={a.dueAt} />
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <Panel id="autopilot" title="Autopilot: the next window">
        <AutopilotCard initial={proposal} canCreate={can(me ?? undefined, "releases:write")} />
      </Panel>

      <Panel id="release-history" title="All releases">
        {releases.length === 0 ? (
          <EmptyState title="No releases yet">
            Plan one from a set of changes, or accept the autopilot's proposal above.
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">This workspace's releases, newest first</caption>
              <thead>
                <tr className="text-left text-xs text-ink-subtle">
                  <th scope="col" className="py-1.5 pr-4 font-semibold">
                    Release
                  </th>
                  <th scope="col" className="py-1.5 pr-4 font-semibold">
                    Status
                  </th>
                  <th scope="col" className="py-1.5 pr-4 font-semibold">
                    Now
                  </th>
                  <th scope="col" className="py-1.5 pr-4 text-right font-semibold">
                    Items
                  </th>
                  <th scope="col" className="py-1.5 pr-4 font-semibold">
                    Created
                  </th>
                </tr>
              </thead>
              <tbody>
                {releases.map((r) => (
                  <tr key={r.id} className="border-t border-border align-top">
                    <th scope="row" className="py-2 pr-4 text-left font-normal">
                      <Link
                        href={`/app/releases/${r.id}`}
                        className="font-medium text-accent-text hover:underline"
                      >
                        {r.name}
                      </Link>
                      {r.kind === "urgent" ? (
                        <Badge tone="warn" className="ml-2">
                          Urgent fix
                        </Badge>
                      ) : null}
                      {r.via === "autopilot" ? (
                        <span className="ml-2 text-xs text-ink-subtle">from the autopilot</span>
                      ) : null}
                    </th>
                    <td className="py-2 pr-4">
                      <Badge tone={RELEASE_STATUS[r.status].tone}>{RELEASE_STATUS[r.status].label}</Badge>
                    </td>
                    <td className="py-2 pr-4 text-xs text-ink-muted">
                      {r.current && !["done", "cancelled", "rejected", "rolled_back"].includes(r.status)
                        ? `${r.current.id}: ${STAGE_STATUS[r.current.status].label.toLowerCase()}`
                        : r.finishedAt
                          ? "Finished"
                          : "–"}
                    </td>
                    <td className="py-2 pr-4 text-right tabular-nums">{r.items}</td>
                    <td className="py-2 pr-4 text-xs text-ink-muted">
                      <LocalTime iso={r.createdAt} />
                      {r.createdBy ? <span className="block">by {r.createdBy}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <p className="flex items-center gap-1 text-xs text-ink-subtle">
        Change windows and freezes are in Settings
        <ArrowRight aria-hidden="true" className="size-3" />
        <Link href="/app/settings#calendar" className="hover:text-ink hover:underline">
          Calendar
        </Link>
      </p>
    </div>
  );
}
