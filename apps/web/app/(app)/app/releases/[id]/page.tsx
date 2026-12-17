import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ReleaseView } from "./release-view";

export const metadata: Metadata = { title: "Release preview · TRiage" };

/** Only the preview exists until releases become workflows (P8): /app/releases/next. */
export default async function ReleasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (id !== "next") notFound();
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-col gap-1">
        <nav aria-label="Breadcrumb" className="text-sm text-ink-subtle">
          <Link href="/app/releases" className="hover:text-ink">
            Releases
          </Link>{" "}
          / <span className="text-ink-muted">Preview</span>
        </nav>
        <h1 className="text-2xl font-semibold tracking-tight">Release preview</h1>
      </div>
      <Suspense>
        <ReleaseView />
      </Suspense>
    </div>
  );
}
