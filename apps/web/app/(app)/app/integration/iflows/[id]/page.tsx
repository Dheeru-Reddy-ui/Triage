import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { RetryingNotice } from "@/components/retrying-notice";
import { can } from "@/lib/me";
import { apiRead, getMe } from "@/lib/server-api";
import type { IflowDetail } from "@/lib/types";
import { IflowView } from "./iflow-view";

const iflowId = (raw: string) => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: `${iflowId(id)} · Integration · TRiage` };
}

/**
 * One iFlow (P11): its review for a stage, the parameter manager (each externalized parameter's
 * value per stage, where it comes from and what is wrong with it), drift between stages, adapters
 * and what its change does.
 */
export default async function IflowPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ target?: string }>;
}) {
  await connection();
  const { id: raw } = await params;
  const { target } = await searchParams;
  const id = iflowId(raw);
  const sid = target?.toUpperCase();
  const [read, me] = await Promise.all([
    apiRead<IflowDetail>(
      `/v1/integration/iflows/${encodeURIComponent(id)}${sid ? `?target=${encodeURIComponent(sid)}` : ""}`,
    ),
    getMe(),
  ]);
  if (!read.ok) {
    // Only the API's 404 (an unknown iFlow or system) means it isn't there; anything else is a busy
    // or unreachable API.
    if (read.status === 404) notFound();
    return (
      <RetryingNotice>
        {read.status === "unreachable"
          ? "The TRiage API isn't answering right now."
          : `TRiage didn't read ${id} in time.`}
      </RetryingNotice>
    );
  }
  return <IflowView initial={read.data} canEdit={can(me ?? undefined, "changes:write")} />;
}
