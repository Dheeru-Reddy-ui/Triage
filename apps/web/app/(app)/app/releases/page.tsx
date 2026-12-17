import { Panel } from "@triage/ui";
import { ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { DEMO_RELEASE } from "@/lib/nav";

export const metadata: Metadata = { title: "Releases · TRiage" };

/**
 * Releases (I.4 screen 5). Durable releases (stages, approvals, freeze windows, deploy and rollback)
 * arrive with the release workflow in P8; until then a release is a preview of any set of changes.
 */
export default function ReleasesPage() {
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Releases</h1>
        <p className="text-sm text-ink-muted">
          Pick changes; the planner orders them, adds what they need, and simulates every import along the
          route before anything moves.
        </p>
      </div>
      <Panel id="next-release" title="Next release">
        <div className="flex flex-col gap-3 text-sm">
          <p>
            The sample release of the demo story: Priya's fix and the two changes it travels with,{" "}
            <span className="font-mono text-xs">{DEMO_RELEASE.join(", ")}</span>, into production.
          </p>
          <Link
            data-nav-item
            href={`/app/releases/next?changes=${DEMO_RELEASE.join(",")}`}
            className="inline-flex items-center gap-1 self-start rounded-sm font-medium text-accent-text hover:underline"
          >
            Preview the release <ArrowRight aria-hidden="true" className="size-4" />
          </Link>
        </div>
      </Panel>
      <Panel id="release-history" title="Release history">
        <p className="text-sm text-ink-muted">
          No releases have run yet. Releases become durable workflows with approvals, freeze windows, deploy
          and rollback in the next phase; each one will be listed here with its evidence.
        </p>
      </Panel>
    </div>
  );
}
