import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { fetchChange } from "@/lib/api";
import { changeId } from "@/lib/ids";
import { can } from "@/lib/me";
import { getMe } from "@/lib/server-api";
import { ReviewScreen } from "./review-screen";
import { ChangeUnavailable } from "./unavailable";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: `${changeId(id)} · TRiage` };
}

export default async function ChangePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ target?: string; review?: string }>;
}) {
  await connection();
  const id = changeId((await params).id);
  const { target, review } = await searchParams;
  const [read, first] = await Promise.all([fetchChange(id, target?.toUpperCase()), getMe()]);
  // The first read of a system's code keeps the API busy for seconds; a /v1/me that timed out behind it
  // must not quietly take away the Run button, so ask again once the change is in.
  const me = first === undefined && read.ok ? await getMe() : first;
  if (!read.ok) {
    // Only the API's 404 (an unknown change or system) means the change isn't there. A read that
    // timed out or failed is a busy or unreachable API: say so, and try again.
    if (read.status === 404) notFound();
    return (
      <ChangeUnavailable
        id={id}
        reason={read.status === "timeout" ? "busy" : read.status === "unreachable" ? "unreachable" : "failed"}
      />
    );
  }
  const detail = read.data;
  return (
    <ReviewScreen
      detail={detail}
      target={detail.target}
      reviewId={review}
      canRun={can(me ?? undefined, "reviews:write")}
    />
  );
}
