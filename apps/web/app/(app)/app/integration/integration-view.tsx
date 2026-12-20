"use client";

import { EmptyState, ErrorState, Panel, Select, SkeletonLines, StatusPill } from "@triage/ui";
import { Layers, Workflow } from "lucide-react";
import Link from "next/link";
import { parseAsString, useQueryState } from "nuqs";
import { useId } from "react";
import { BusinessChangeCard } from "@/components/business-change";
import { TYPE_WORDS } from "@/lib/ids";
import { useIntegration } from "@/lib/queries";
import type { IntegrationArtifact, IntegrationOverview } from "@/lib/types";

/**
 * The integration screen (P11): business changes with their readiness for a stage, then every iFlow,
 * MTA and OData contract with the version each stage runs and the changes that ship a new one.
 */
export function IntegrationView({
  initial,
  target: asked,
}: {
  initial?: IntegrationOverview | undefined;
  target?: string | undefined;
}) {
  const [target, setTarget] = useQueryState("target", parseAsString.withOptions({ history: "replace" }));
  const sid = target?.toUpperCase() || asked || undefined;
  const { data, isPending, isError, error, refetch } = useIntegration(
    sid,
    initial && (!sid || initial.target === sid) ? initial : undefined,
  );
  const selectId = useId();

  if (isPending) return <SkeletonLines lines={6} label="Reading the integration content" />;
  if (isError) return <ErrorState message={error.message} onRetry={() => void refetch()} />;

  const q = `?target=${encodeURIComponent(data.target)}`;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <label htmlFor={selectId} className="text-xs font-medium text-ink-muted">
          Stage
        </label>
        <Select
          id={selectId}
          className="w-auto self-start"
          value={data.target}
          onChange={(e) => void setTarget(e.target.value)}
        >
          {data.systems.map((s) => (
            <option key={s.sid} value={s.sid}>
              {s.sid} · {s.role}
            </option>
          ))}
        </Select>
      </div>

      <Panel id="business-changes" title="Business changes">
        {data.businessChanges.length === 0 ? (
          <EmptyState icon={<Layers aria-hidden="true" className="size-4" />} title="No business changes">
            A business change is two or more changes on one ticket: a transport with the iFlow package or MTA
            it needs, for example.
          </EmptyState>
        ) : (
          <div
            className={data.businessChanges.length > 1 ? "grid gap-6 lg:grid-cols-2" : "flex flex-col gap-6"}
          >
            {data.businessChanges.map((bc) => (
              <BusinessChangeCard key={bc.id} bc={bc} />
            ))}
          </div>
        )}
      </Panel>

      <Panel id="artifacts" title="iFlows, MTAs and OData contracts">
        {data.artifacts.length === 0 ? (
          <EmptyState
            icon={<Workflow aria-hidden="true" className="size-4" />}
            title="No integration content"
          >
            The landscape has no iFlows, MTAs or OData contracts yet.
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">
                Each artifact, the version each stage runs, and the changes that ship it, with their decision
                for {data.target}
              </caption>
              <thead>
                <tr className="text-left text-xs text-ink-subtle">
                  <th scope="col" className="py-1.5 pr-4 font-semibold">
                    Artifact
                  </th>
                  <th scope="col" className="py-1.5 pr-4 font-semibold">
                    Type
                  </th>
                  {data.systems.map((s) => (
                    <th key={s.sid} scope="col" className="py-1.5 pr-4 font-mono font-semibold">
                      {s.sid}
                    </th>
                  ))}
                  <th scope="col" className="py-1.5 pr-4 font-semibold">
                    Changes, for {data.target}
                  </th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {data.artifacts.map((a) => (
                  <ArtifactRow key={a.key} a={a} systems={data.systems} q={q} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <p className="text-xs text-ink-subtle">Data: {data.about}.</p>
    </div>
  );
}

function ArtifactRow({
  a,
  systems,
  q,
}: {
  a: IntegrationArtifact;
  systems: IntegrationOverview["systems"];
  q: string;
}) {
  const label = (v?: number, version?: string) => (version ? version : v ? `v${v}` : undefined);
  return (
    <tr className="border-t border-border align-top">
      <th scope="row" className="py-2 pr-4 text-left font-normal">
        {a.type === "IFLW" ? (
          <Link
            href={`/app/integration/iflows/${encodeURIComponent(a.id)}${q}`}
            className="font-medium text-accent-text hover:underline"
          >
            {a.name}
          </Link>
        ) : (
          <span className="font-medium">{a.name}</span>
        )}
        <span className="block font-mono text-xs text-ink-subtle">
          {a.key}
          {a.package && a.package !== a.id ? ` · ${a.package}` : ""}
        </span>
      </th>
      <td className="py-2 pr-4 text-xs">{TYPE_WORDS[a.type]}</td>
      {systems.map((s) => {
        const st = a.stages.find((x) => x.system === s.sid);
        const shown = label(st?.v, st?.version);
        return (
          <td key={s.sid} className="py-2 pr-4 font-mono text-xs">
            {shown ?? <span className="text-ink-subtle">not deployed</span>}
          </td>
        );
      })}
      <td className="py-2 pr-4">
        {a.changes.length === 0 ? (
          <span className="text-xs text-ink-subtle">none</span>
        ) : (
          <ul className="flex flex-col gap-1">
            {a.changes.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2 text-xs">
                <Link
                  href={`/app/changes/${encodeURIComponent(c.id)}${q}`}
                  className="font-mono text-accent-text hover:underline"
                >
                  {c.id}
                </Link>
                <span className="text-ink-muted">
                  to {label(c.v, c.version)}
                  {c.ticket ? ` · ${c.ticket}` : ""}
                </span>
                {c.decision ? <StatusPill decision={c.decision} size="sm" /> : null}
              </li>
            ))}
          </ul>
        )}
      </td>
    </tr>
  );
}
