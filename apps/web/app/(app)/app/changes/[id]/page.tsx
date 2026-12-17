import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { fetchChange } from "@/lib/api";
import { can } from "@/lib/me";
import { getMe } from "@/lib/server-api";
import { ReviewScreen } from "./review-screen";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: `${id.toUpperCase()} · TRiage` };
}

export default async function ChangePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ target?: string; review?: string }>;
}) {
  await connection();
  const { id } = await params;
  const { target, review } = await searchParams;
  const [detail, first] = await Promise.all([fetchChange(id.toUpperCase(), target?.toUpperCase()), getMe()]);
  // The first read of a system's code keeps the API busy for seconds; a /v1/me that timed out behind it
  // must not quietly take away the Run button, so ask again once the change is in.
  const me = first === undefined && detail !== undefined ? await getMe() : first;
  if (detail === undefined) {
    // 404 from the API (unknown change or system) and an unreachable API look the same from here;
    // the API is reachable if /v1/me answered.
    if (me) notFound();
    return (
      <div className="mx-auto max-w-3xl px-6 py-16 text-sm text-ink-muted">
        The TRiage API is not reachable, so this change can't be reviewed right now.
      </div>
    );
  }
  return (
    <ReviewScreen
      detail={detail}
      target={detail.target}
      reviewId={review}
      canRun={can(me ?? undefined, "reviews:write")}
    />
  );
}
