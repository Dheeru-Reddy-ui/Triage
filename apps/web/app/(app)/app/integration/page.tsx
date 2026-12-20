import type { Metadata } from "next";
import { connection } from "next/server";
import { apiJson } from "@/lib/server-api";
import type { IntegrationOverview } from "@/lib/types";
import { IntegrationView } from "./integration-view";

export const metadata: Metadata = { title: "Integration · TRiage" };

/**
 * Integration Suite and BTP (P11, M6): the iFlows, MTAs and OData contracts in the landscape, what
 * each stage runs, and business changes: one ticket's transports, iFlow packages and MTAs together.
 */
export default async function IntegrationPage({
  searchParams,
}: {
  searchParams: Promise<{ target?: string }>;
}) {
  await connection();
  const { target } = await searchParams;
  const sid = target?.toUpperCase();
  const initial = await apiJson<IntegrationOverview>(
    `/v1/integration${sid ? `?target=${encodeURIComponent(sid)}` : ""}`,
  );
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Integration</h1>
        <p className="max-w-3xl text-sm text-ink-muted">
          iFlows on SAP Integration Suite, MTAs on SAP BTP and the OData contracts between them, with what
          each stage runs. A business change is one ticket&apos;s transports, iFlow packages and MTAs: it is
          ready for a stage only when none of them blocks there.
        </p>
      </div>
      <IntegrationView initial={initial} target={sid} />
    </div>
  );
}
