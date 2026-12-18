"use client";

import {
  Badge,
  Button,
  cn,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Panel,
  RC_MEANING,
  Select,
  SkeletonLines,
  StatusPill,
} from "@triage/ui";
import { CheckCircle2, CircleDashed, Download, Lock, Plus, X, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsArrayOf, parseAsString, useQueryStates } from "nuqs";
import { type FormEvent, useId, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { PlanGraph } from "@/components/graphs";
import { api } from "@/lib/client-api";
import { DEMO_RELEASE } from "@/lib/nav";
import { useReleasePreview } from "@/lib/queries";
import type { ReleasePreview, SimulatedImport } from "@/lib/types";

const FILTERS = {
  changes: parseAsArrayOf(parseAsString, ",").withDefault([...DEMO_RELEASE]),
  target: parseAsString.withDefault(""),
};

const STATUS: Record<SimulatedImport["status"], string> = {
  imported: "imports",
  already_imported: "already there",
  skipped: "skipped",
  failed: "fails",
};

function rcTone(rc: number | null): "pass" | "warn" | "block" | "neutral" {
  if (rc === null) return "neutral";
  return rc >= 8 ? "block" : rc >= 4 ? "warn" : "pass";
}

type StageState = "done" | "blocked" | "waiting" | "later";

function Stage({ title, state, detail }: { title: string; state: StageState; detail: string }) {
  const Icon =
    state === "done" ? CheckCircle2 : state === "blocked" ? XCircle : state === "later" ? Lock : CircleDashed;
  const word = { done: "done", blocked: "blocked", waiting: "waiting", later: "once the release exists" }[
    state
  ];
  return (
    <li className="flex min-w-40 flex-1 flex-col gap-1 rounded-md border border-border p-3">
      <span className="flex items-center gap-1.5 text-sm font-medium">
        <Icon
          aria-hidden="true"
          className={cn(
            "size-4",
            state === "done" && "text-pass",
            state === "blocked" && "text-block",
            (state === "waiting" || state === "later") && "text-ink-subtle",
          )}
        />
        {title}
      </span>
      <span className="text-xs text-ink-muted">
        <span className="sr-only">{word}: </span>
        {detail}
      </span>
    </li>
  );
}

/** Turns the planned changes into a release: its workflow starts at once (P8). */
function CreateRelease({ data, blocked }: { data: ReleasePreview; blocked: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      const r = await api<{ id: string }>("/releases", {
        method: "POST",
        body: {
          name: String(f.get("name") ?? "").trim(),
          kind: String(f.get("kind") ?? "normal"),
          production: data.target,
          items: data.plan.order.map((ref) => ({ kind: "transport", ref })),
        },
      });
      router.push(`/app/releases/${r.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The release couldn't be created.");
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 text-sm">
      <Field label="Name">
        {(p) => (
          <Input
            {...p}
            name="name"
            required
            maxLength={120}
            defaultValue={`Release ${new Date().toISOString().slice(0, 10)}`}
          />
        )}
      </Field>
      <Field label="Route">
        {(p) => (
          <Select {...p} name="kind" defaultValue="normal">
            <option value="normal">Normal: QA and the CAB approve, then the next change window</option>
            <option value="urgent">
              Urgent fix: the CAB alone, no window, a review within 24 hours after
            </option>
          </Select>
        )}
      </Field>
      <p className="text-xs text-ink-muted">
        {data.plan.order.length} transport{data.plan.order.length === 1 ? "" : "s"} in the planned order, into{" "}
        {data.target}. The release reviews, plans and simulates them again before anything moves.
      </p>
      {blocked ? (
        <p className="rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
          The plan has blockers: the release will stop at them until someone with the right to deploy
          overrides them with a reason.
        </p>
      ) : null}
      <FormError message={error} />
      <Button type="submit" size="sm" className="self-start" disabled={busy || data.plan.order.length === 0}>
        {busy ? "Creating…" : "Create the release"}
      </Button>
    </form>
  );
}

/**
 * Planning a release (I.4 screen 5): the stages, the plan as a graph, the simulated imports along the
 * route and its evidence; then the release itself, a durable workflow (P8).
 */
export function ReleaseView({ canCreate = false }: { canCreate?: boolean }) {
  const [f, setF] = useQueryStates(FILTERS, { history: "replace" });
  const asked = [...new Set(f.changes.map((c) => c.trim().toUpperCase()).filter(Boolean))].slice(0, 40);
  const { data, isPending, isError, error, refetch } = useReleasePreview(f.target, asked);
  const [adding, setAdding] = useState("");
  const addId = useId();

  const add = () => {
    const id = adding.trim().toUpperCase();
    if (!id || asked.includes(id)) return setAdding("");
    void setF({ changes: [...asked, id] });
    setAdding("");
  };
  const remove = (id: string) => void setF({ changes: asked.filter((c) => c !== id) });

  const download = (d: ReleasePreview) => {
    const blob = new Blob(
      [
        JSON.stringify(
          { kind: "triage.release-preview", generatedAt: new Date().toISOString(), ...d },
          null,
          2,
        ),
      ],
      {
        type: "application/json",
      },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `release-preview-${d.target}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sim = data?.simulation;
  const planBlocked = data ? data.plan.decision === "BLOCK" || data.plan.blockers.length > 0 : false;
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="release-changes" className="flex flex-col gap-2">
        <h2 id="release-changes" className="text-sm font-semibold">
          Changes asked for
        </h2>
        <ul className="flex flex-wrap gap-2">
          {asked.map((id) => (
            <li
              key={id}
              className="flex items-center gap-1 rounded-md border border-border bg-surface py-0.5 pr-0.5 pl-2"
            >
              <span className="font-mono text-xs">{id}</span>
              <button
                type="button"
                onClick={() => remove(id)}
                aria-label={`Remove ${id}`}
                className="inline-flex size-6 items-center justify-center rounded-sm text-ink-muted hover:bg-surface-muted hover:text-ink"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            </li>
          ))}
          <li>
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                add();
              }}
            >
              <label htmlFor={addId} className="sr-only">
                Add a change by id
              </label>
              <Input
                id={addId}
                className="h-8 w-40 font-mono text-xs"
                placeholder="K4DK900250"
                value={adding}
                maxLength={20}
                onChange={(e) => setAdding(e.target.value)}
              />
              <Button size="sm" variant="secondary" type="submit" disabled={!adding.trim()}>
                <Plus aria-hidden="true" />
                Add
              </Button>
            </form>
          </li>
        </ul>
      </section>

      {asked.length === 0 ? (
        <EmptyState title="No changes in this release">
          Add a change by its id to plan and simulate it.
        </EmptyState>
      ) : isPending ? (
        <SkeletonLines lines={6} label="Planning and simulating" />
      ) : isError ? (
        <ErrorState
          title="The release couldn't be planned"
          message={error.message}
          onRetry={() => void refetch()}
        />
      ) : (
        <>
          <section aria-labelledby="stages-title" className="flex flex-col gap-2">
            <h2 id="stages-title" className="text-sm font-semibold">
              Stages into {data.target}
            </h2>
            <ol className="flex flex-wrap gap-2">
              <Stage
                title="Plan"
                state={planBlocked ? "blocked" : "done"}
                detail={
                  planBlocked
                    ? `${data.plan.blockers.length} blocker${data.plan.blockers.length === 1 ? "" : "s"}`
                    : `${data.plan.order.length} transports in ${data.plan.steps.length} steps`
                }
              />
              {sim?.systems.map((s) => (
                <Stage
                  key={s.system}
                  title={`Simulate ${s.system}`}
                  state={s.maxRc >= 8 ? "blocked" : "done"}
                  detail={`RC ${s.maxRc}: ${RC_MEANING[s.maxRc] ?? ""}`}
                />
              ))}
              <Stage title="Approvals" state="later" detail="QA, then the CAB" />
              <Stage title={`Deploy to ${data.target}`} state="later" detail="in the next change window" />
            </ol>
          </section>

          <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Panel id="plan" title="Import plan">
              <div className="flex flex-col gap-4">
                <PlanGraph
                  changes={data.changes.map((c) => ({
                    id: c.id,
                    description: c.description,
                    requested: c.requested,
                    latest: c.latest,
                  }))}
                  edges={data.plan.edges}
                  height={280}
                />
                <ol className="flex flex-col gap-1 text-sm">
                  {data.plan.steps.map((step, i) => (
                    <li key={step.join("+")} className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-ink-subtle">Step {i + 1}</span>
                      {step.map((id) => (
                        <Link
                          key={id}
                          href={`/app/changes/${id}?target=${data.target}`}
                          // 24 px tall at least: a target a finger or a shaky hand can hit (WCAG 2.5.8).
                          className="inline-flex min-h-6 items-center font-mono text-xs text-accent-text hover:underline"
                        >
                          {id}
                        </Link>
                      ))}
                      {step.length > 1 ? <Badge tone="outline">one run: they need each other</Badge> : null}
                    </li>
                  ))}
                </ol>
                {data.plan.notes.length > 0 ? (
                  <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-ink-muted">
                    {data.plan.notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                ) : null}
                {data.plan.blockers.length > 0 ? (
                  <ul className="flex flex-col gap-1 text-sm">
                    {data.plan.blockers.map((b) => (
                      <li key={`${b.transport}-${b.object}-${b.reason}`} className="flex items-start gap-2">
                        <StatusPill size="sm" decision="BLOCK" />
                        <span>
                          <span className="font-mono text-xs">{b.transport}</span> {b.detail}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </Panel>

            <div className="flex flex-col gap-6">
              <Panel id="create" title="Create the release">
                {canCreate ? (
                  <CreateRelease data={data} blocked={planBlocked} />
                ) : (
                  <p className="text-sm text-ink-muted">
                    Your role can plan releases but not create them: a release manager or an admin can.
                  </p>
                )}
              </Panel>
              <Panel id="evidence" title="Evidence">
                <div className="flex flex-col gap-3 text-sm">
                  <p className="text-ink-muted">
                    The plan, every simulated import and the latest review of each change, as one JSON file.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => download(data)}>
                      <Download aria-hidden="true" />
                      Download the evidence
                    </Button>
                  </div>
                </div>
              </Panel>
            </div>
          </div>

          <Panel id="simulation" title="Simulated imports">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">
                  Each transport's simulated import into each system of the route, in plan order
                </caption>
                <thead>
                  <tr className="text-left text-xs text-ink-subtle">
                    <th scope="col" className="py-1.5 pr-4 font-semibold">
                      Transport
                    </th>
                    <th scope="col" className="py-1.5 pr-4 font-semibold">
                      Last review
                    </th>
                    {sim?.systems.map((s) => (
                      <th key={s.system} scope="col" className="py-1.5 pr-4 font-mono font-semibold">
                        {s.system}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.changes.map((c) => (
                    <tr key={c.id} className="border-t border-border align-top">
                      <th scope="row" className="py-2 pr-4 text-left font-normal">
                        <span className="font-mono text-xs">{c.id}</span>
                        {c.requested ? null : (
                          <span className="ml-2 text-xs text-ink-subtle">added by the planner</span>
                        )}
                        <span className="block text-xs text-ink-muted">{c.description}</span>
                      </th>
                      <td className="py-2 pr-4">
                        {c.latest ? (
                          <StatusPill
                            size="sm"
                            decision={c.latest.decision}
                            needsHuman={c.latest.needsHuman}
                          />
                        ) : (
                          <span className="text-xs text-ink-subtle">Not reviewed</span>
                        )}
                      </td>
                      {sim?.systems.map((s) => {
                        const imp = s.imports.find((i) => i.transport === c.id);
                        const tone = rcTone(imp?.rc ?? null);
                        return (
                          <td key={s.system} className="py-2 pr-4">
                            {imp ? (
                              <span className="flex flex-col gap-0.5">
                                <Badge tone={tone === "neutral" ? "outline" : tone}>
                                  {imp.rc === null
                                    ? STATUS[imp.status]
                                    : `RC ${imp.rc} · ${STATUS[imp.status]}`}
                                </Badge>
                                {imp.blockers.map((b) => (
                                  <span
                                    key={`${b.check}-${b.object}-${b.line}`}
                                    className="text-xs text-ink-muted"
                                  >
                                    {b.message}
                                  </span>
                                ))}
                              </span>
                            ) : (
                              <span className="text-xs text-ink-subtle">–</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}
