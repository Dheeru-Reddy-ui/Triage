"use client";

import { Badge, Button, CleanCoreBadge, EmptyState, ErrorState, Panel, SkeletonLines } from "@triage/ui";
import { CheckCircle2, Download, Leaf, Wand2, XCircle } from "lucide-react";
import { useState } from "react";
import { PatchDiff, UseLine } from "@/components/clean-core";
import { ApiError, api } from "@/lib/client-api";
import { noCatalog, useChangeCleanCore } from "@/lib/queries";
import type { CleanCoreChange, CleanCoreFix, CleanCoreLevel, CleanCoreUse } from "@/lib/types";

const RANK: Record<CleanCoreLevel, number> = { D: 0, C: 1, B: 2, A: 3 };
const idOf = (u: CleanCoreUse) => `${u.object}|${u.write ? "w" : "r"}`;

type Asked = { status: "asking" } | { status: "error"; message: string } | CleanCoreFix;

/**
 * Clean core for one change (P10): each object it ships with its level before and after, the SAP
 * objects it uses (worst first, the ones it adds marked), their successors, and a fix for a use, shown
 * only once abaplint finds nothing new with it in the target.
 */
export function CleanCorePanel({
  change,
  target,
  canFix,
}: {
  change: string;
  target: string;
  canFix: boolean;
}) {
  const { data, isPending, isError, error, refetch } = useChangeCleanCore(change, target);
  const [asked, setAsked] = useState<Record<string, Asked>>({});
  const sarif = `/v1/changes/${encodeURIComponent(change)}/clean-core?target=${encodeURIComponent(target)}&format=sarif`;

  const suggest = async (object: string, use: string) => {
    const k = `${object} ${use}`;
    setAsked((a) => ({ ...a, [k]: { status: "asking" } }));
    try {
      const r = await api<CleanCoreFix>(
        `/changes/${encodeURIComponent(change)}/clean-core/fix?target=${encodeURIComponent(target)}`,
        { method: "POST", body: { object, use } },
      );
      setAsked((a) => ({ ...a, [k]: r }));
    } catch (e) {
      const message = e instanceof ApiError || e instanceof Error ? e.message : String(e);
      setAsked((a) => ({ ...a, [k]: { status: "error", message } }));
    }
  };

  return (
    <Panel
      id="clean-core"
      title="Clean core"
      actions={
        data?.objects.length ? (
          <a
            href={sarif}
            download={`${change.toLowerCase()}-clean-core.sarif`}
            className="flex items-center gap-1.5 text-xs text-accent-text hover:underline"
          >
            <Download aria-hidden="true" className="size-3.5" />
            SARIF
          </a>
        ) : null
      }
    >
      {isPending ? (
        <SkeletonLines lines={3} label="Reading the SAP objects the change uses" />
      ) : isError ? (
        noCatalog(error) ? (
          <EmptyState title="Not rated" icon={<Leaf aria-hidden="true" className="size-4" />}>
            The Cloudification Repository isn&apos;t loaded, so TRiage can&apos;t rate the SAP objects this
            change uses.
          </EmptyState>
        ) : (
          <ErrorState message={error.message} onRetry={() => void refetch()} />
        )
      ) : data.objects.length === 0 ? (
        <EmptyState title="No code to rate">This change ships no ABAP code objects.</EmptyState>
      ) : (
        <div className="flex flex-col gap-4">
          <Summary data={data} />
          {data.objects.map((o) => {
            const uses = [...o.uses]
              .filter((u) => u.level !== "A")
              .sort((a, b) => RANK[a.level] - RANK[b.level] || a.name.localeCompare(b.name));
            const released = o.uses.length - uses.length;
            return (
              <section key={o.key} aria-label={`${o.key} clean core`} className="flex flex-col gap-2">
                <h3 className="flex flex-wrap items-center gap-2 text-sm">
                  <CleanCoreBadge level={o.level} compact note="it uses no SAP object" />
                  <span className="font-mono text-xs font-semibold">{o.key}</span>
                  {o.cloud ? <Badge tone="outline">ABAP Cloud</Badge> : null}
                  <span className="text-xs font-normal text-ink-subtle">
                    {o.before
                      ? `v${o.before.v ?? "?"} ${o.before.level ? `Level ${o.before.level}` : "no SAP use"} → v${o.v ?? "?"} ${o.level ? `Level ${o.level}` : "no SAP use"}`
                      : `new in ${target}: ${o.level ? `Level ${o.level}` : "no SAP use"}`}
                  </span>
                </h3>
                {uses.length === 0 ? (
                  <p className="text-xs text-ink-muted">
                    {o.uses.length
                      ? `Uses ${o.uses.length} SAP object${o.uses.length === 1 ? "" : "s"}, all released APIs.`
                      : "Uses no SAP object."}
                  </p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {uses.map((u) => {
                      const id = idOf(u);
                      const k = `${o.key} ${id}`;
                      return (
                        <li key={id} className="flex flex-col gap-2 text-xs text-ink-muted">
                          <p className="flex flex-wrap items-baseline gap-x-1.5">
                            {o.introduced.includes(id) ? <Badge tone="warn">New</Badge> : null}
                            <span>
                              <UseLine use={u} />
                            </span>
                          </p>
                          {u.fixable && canFix ? (
                            <FixArea
                              asked={asked[k]}
                              by={u.fixable}
                              onAsk={() => void suggest(o.key, id)}
                              name={u.name}
                              target={target}
                            />
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {released && uses.length ? (
                  <p className="text-xs text-ink-subtle">
                    And {released} released API{released === 1 ? "" : "s"} (Level A).
                  </p>
                ) : null}
              </section>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

function Summary({ data }: { data: CleanCoreChange }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
      <CleanCoreBadge level={data.level} note="it uses no SAP object" />
      {data.introduced
        ? `It adds uses at Level ${data.introduced} at worst.`
        : "It adds no use of an SAP object."}
    </p>
  );
}

function FixArea({
  asked,
  by,
  name,
  target,
  onAsk,
}: {
  asked: Asked | undefined;
  by: "rules" | "model";
  name: string;
  target: string;
  onAsk: () => void;
}) {
  if (!asked || asked.status === "error")
    return (
      <div className="flex flex-col items-start gap-1">
        <Button size="sm" variant="secondary" onClick={onAsk}>
          <Wand2 aria-hidden="true" />
          Suggest a fix
        </Button>
        <span className="text-ink-subtle">
          {by === "rules"
            ? "A rule rewrites the read to the successor view."
            : "The workspace's model writes it."}{" "}
          TRiage shows it only if abaplint finds nothing new.
        </span>
        {asked?.status === "error" ? (
          <p role="alert" className="text-block">
            {asked.message}
          </p>
        ) : null}
      </div>
    );
  if (asked.status === "asking")
    return (
      <p role="status" className="text-ink-subtle">
        Writing a fix for {name} and checking it with abaplint…
      </p>
    );
  if (asked.status === "verified")
    return (
      <div className="flex flex-col gap-2 rounded-md border border-border p-3">
        <p className="flex flex-wrap items-center gap-1.5 font-medium text-pass">
          <CheckCircle2 aria-hidden="true" className="size-4" />
          Checked with abaplint in {target}: no new findings
        </p>
        <p>
          {asked.explanation}{" "}
          <span className="text-ink-subtle">
            Written by {asked.by === "rules" ? "a rule" : "the model"}
            {asked.levelBefore && asked.levelAfter && asked.levelBefore !== asked.levelAfter
              ? `; the object goes from Level ${asked.levelBefore} to Level ${asked.levelAfter}`
              : ""}
            .
          </span>
        </p>
        <PatchDiff before={asked.before} after={asked.after} file={asked.file} />
      </div>
    );
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border p-3">
      <p className="flex items-center gap-1.5 font-medium text-ink">
        <XCircle aria-hidden="true" className="size-4 text-ink-subtle" />
        No fix shown
      </p>
      <p>
        {asked.reason}
        {asked.status === "none" && asked.modelMay
          ? " A model could write one: add a provider key in Settings, or wait for the shared quota."
          : ""}
      </p>
      {asked.status === "rejected" && asked.newIssues?.length ? (
        <ul className="list-disc pl-4">
          {asked.newIssues.slice(0, 5).map((i) => (
            <li key={`${i.row ?? 0}-${i.message}`}>
              {i.row ? `line ${i.row}: ` : ""}
              {i.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
