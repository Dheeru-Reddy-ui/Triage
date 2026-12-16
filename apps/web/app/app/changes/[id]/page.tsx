import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { fetchChanges } from "@/lib/api";
import { ReviewScreen } from "./review-screen";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: `${id} · TRiage` };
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
  const list = await fetchChanges();
  if (!list)
    return (
      <main className="mx-auto max-w-3xl px-6 py-16 text-sm text-ink-muted">
        The TRiage API is not reachable, so this change can't be reviewed right now.
      </main>
    );
  const change = list.changes.find((c) => c.id === id.toUpperCase());
  if (!change) notFound();
  const system =
    list.systems.find((s) => s.sid === target?.toUpperCase()) ?? list.systems.find((s) => s.role === "PRD");
  if (!system) notFound();
  return (
    <ReviewScreen
      reviewId={review}
      change={change.id}
      target={system.sid}
      info={{
        id: change.id,
        author: change.author,
        ticket: change.ticket,
        description: change.description,
        targetRole: system.role,
      }}
    />
  );
}
