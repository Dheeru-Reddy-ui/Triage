import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { can } from "@/lib/me";
import { apiJson, getMe } from "@/lib/server-api";
import type { ReleaseDetail } from "@/lib/types";
import { ReleaseDetailView } from "./release-detail";
import { ReleaseView } from "./release-view";

export const metadata: Metadata = { title: "Release · TRiage" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Crumbs({ here }: { here: string }) {
  return (
    <nav aria-label="Breadcrumb" className="text-sm text-ink-subtle">
      <Link href="/app/releases" className="hover:text-ink">
        Releases
      </Link>{" "}
      / <span className="text-ink-muted">{here}</span>
    </nav>
  );
}

/** /app/releases/next plans a release before it exists; /app/releases/<id> is one release. */
export default async function ReleasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (id === "next") {
    await connection();
    const me = await getMe();
    return (
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
        <div className="flex flex-col gap-1">
          <Crumbs here="Plan" />
          <h1 className="text-2xl font-semibold tracking-tight">Plan a release</h1>
        </div>
        <Suspense>
          <ReleaseView canCreate={can(me ?? undefined, "releases:write")} />
        </Suspense>
      </div>
    );
  }
  if (!UUID.test(id)) notFound();
  await connection();
  const [me, release] = await Promise.all([getMe(), apiJson<ReleaseDetail>(`/v1/releases/${id}`)]);
  if (!release) notFound();
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-col gap-1">
        <Crumbs here={release.name} />
        <h1 className="text-2xl font-semibold tracking-tight">{release.name}</h1>
      </div>
      <ReleaseDetailView
        id={id}
        initial={release}
        viewer={{ permissions: me?.permissions ?? [], role: me?.role, userId: me?.user?.id }}
      />
    </div>
  );
}
