"use client";

import { Panel } from "@triage/ui";
import { BusinessChangeCard } from "@/components/business-change";
import { useBusinessChange } from "@/lib/queries";

/**
 * The business change this change belongs to (P11): its ticket's other transports, iFlow packages and
 * MTAs, each with its decision for the target. Nothing shows for a change that is its ticket's only one.
 */
export function BusinessChangePanel({ change, target }: { change: string; target: string }) {
  const { data } = useBusinessChange(change, target);
  if (!data) return null;
  return (
    <Panel id="business-change" title="Business change">
      <BusinessChangeCard bc={data} current={change} />
    </Panel>
  );
}
