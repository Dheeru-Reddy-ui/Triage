"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  CleanCoreBadge,
  type Decision,
  DiffWithFindings,
  EvidenceDrawer,
  FindingList,
  markers,
  type ReviewOutcome,
  type ReviewState,
  type Selected,
  TraceFeed,
  type TraceItem,
  traceItem,
  VerdictCard,
} from "@triage/ui";
import { Code2, RotateCcw, TableProperties } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { createParser, debounce, useQueryState } from "nuqs";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { RiskPanel } from "@/components/incidents";
import { ChangeTests } from "@/components/test-intelligence";
import { invalidateReviewed, noCatalog, useChange, useChangeCleanCore } from "@/lib/queries";
import type { ChangeDetail } from "@/lib/types";
import { BlastRadiusPanel } from "./blast-radius";
import { BusinessChangePanel } from "./business-change-panel";
import { CleanCorePanel } from "./clean-core-panel";

// Selecting a finding changes only the list and the drawer: the heavy panels (the graph above all)
// keep their render, so the click answers at once (INP, plan I.1). Left out, the clean-core and
// business-change panels added about 20 ms to the click on a CPU four times slower.
const Verdict = memo(VerdictCard);
const Trace = memo(TraceFeed);
const BlastRadius = memo(BlastRadiusPanel);
const CleanCore = memo(CleanCorePanel);
const BusinessChange = memo(BusinessChangePanel);
const Risk = memo(RiskPanel);
const Impact = memo(ChangeTests);

/**
 * The selected finding lives in the URL (I.5), so its evidence can be linked: `?finding=gate-0`. The
 * screen follows the selection at once; the address follows half a second after the last change.
 * Writing it makes Next's router restore its state, about 30 ms of a click on a CPU four times
 * slower, which then lands outside the interaction (INP, plan I.1). A navigation drops a pending write.
 */
const findingParam = createParser<Selected>({
  parse: (v) => {
    const m = /^(gate|ai)-(\d{1,3})$/.exec(v);
    return m ? { kind: m[1] as Selected["kind"], index: Number(m[2]) } : null;
  },
  serialize: (f) => `${f.kind}-${f.index}`,
  eq: (a, b) => a.kind === b.kind && a.index === b.index,
}).withOptions({ history: "replace", limitUrlUpdates: debounce(500) });

/** Whether a linked finding exists in this review: a link to one that doesn't opens nothing. */
function hasFinding(outcome: ReviewOutcome, f: Selected): boolean {
  if (f.kind === "gate") return f.index < outcome.gate.findings.length;
  return outcome.ai.source === "agent" && f.index < outcome.ai.findings.length;
}

// The editor view: Monaco is ~4 MB, so it loads only when someone opens it.
const MonacoDiff = dynamic(() => import("@/components/monaco-diff"), {
  ssr: false,
  loading: () => <p className="px-5 py-4 text-sm text-ink-muted">Loading the editor…</p>,
});

const EVENTS = [
  "gate",
  "screen",
  "step",
  "tool",
  "answer",
  "validated",
  "verified",
  "merged",
  "offline",
  "failed",
  "error",
  "result",
];

/**
 * The change review (I.4 screen 1, the hero). Opening it streams a fresh review; `reviewId` opens a
 * stored one from the history instead. "Run again" starts a new review for people who may.
 */
export function ReviewScreen({
  detail: initial,
  target,
  reviewId,
  canRun,
}: {
  detail: ChangeDetail;
  target: string;
  reviewId?: string | undefined;
  canRun: boolean;
}) {
  const client = useQueryClient();
  const { data: detail = initial } = useChange(initial.id, target, initial);
  const change = detail.id;
  const [trace, setTrace] = useState<TraceItem[]>([]);
  const [exportId, setExportId] = useState<string>();
  const [outcome, setOutcome] = useState<ReviewOutcome>();
  const [state, setState] = useState<ReviewState>(reviewId || canRun || initial.latest ? "loading" : "empty");
  const [preliminary, setPreliminary] = useState<{ decision: Decision; rc: number }>();
  const [failure, setFailure] = useState<string>();
  const [finding, setFinding] = useQueryState("finding", findingParam);
  const selected = finding && outcome && hasFinding(outcome, finding) ? finding : undefined;
  // Highlight the selected line first. Opening a modal also locks scroll and transfers focus.
  const [drawer, setDrawer] = useState(selected);
  useEffect(() => {
    if (!selected) {
      setDrawer(undefined);
      return;
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setDrawer(selected));
    });
    return () => cancelAnimationFrame(frame);
  }, [selected]);
  const [runs, setRuns] = useState(0);
  // The newest stored review: the one there was on opening, then the one this screen ran. The screen
  // shows it rather than spending another AI run on a change already reviewed (also when the persona
  // changes). With none, a review starts at once (the hero streams).
  const latest = useRef(detail.latest?.id);
  // The press of "Run again" the last stream answered: only a new press starts another one.
  const served = useRef(0);

  useEffect(() => {
    void runs;
    const press = runs > served.current;
    const stored = press ? undefined : runs === 0 ? (reviewId ?? latest.current) : latest.current;
    setTrace([]);
    setExportId(undefined);
    setOutcome(undefined);
    // A linked finding belongs to the stored review; a new review starts with none selected.
    if (!stored) void setFinding(null);
    setPreliminary(undefined);
    setFailure(undefined);
    if (stored) {
      setState("loading");
      const ctl = new AbortController();
      fetch(`/v1/reviews/${encodeURIComponent(stored)}`, { signal: ctl.signal })
        .then(async (res) => {
          const body = (await res.json()) as ReviewOutcome & { error?: string };
          if (!res.ok) throw new Error(body.error ?? `the API answered ${res.status}`);
          setExportId(stored);
          setOutcome(body);
          setTrace([
            {
              key: "stored",
              kind: "check",
              title: "Stored review",
              detail: canRun
                ? "Opened from the history. Run again starts a new review."
                : "Opened from the history.",
            },
          ]);
          setState("done");
        })
        .catch((err: Error) => {
          if (err.name === "AbortError") return;
          setFailure(err.message);
          setState("error");
        });
      return () => ctl.abort();
    }
    if (!canRun) {
      setState("empty");
      return;
    }
    served.current = runs;
    setState("streaming");
    const es = new EventSource(
      `/api/reviews/stream?change=${encodeURIComponent(change)}&target=${encodeURIComponent(target)}`,
    );
    let n = 0;
    let finished = false;
    const onEvent = (ev: MessageEvent<string>) => {
      const data = JSON.parse(ev.data) as Record<string, unknown>;
      if (ev.type === "result") {
        finished = true;
        if (typeof data.id === "string") {
          latest.current = data.id;
          setExportId(data.id);
        }
        setOutcome(data as unknown as ReviewOutcome);
        setState("done");
        es.close();
        invalidateReviewed(client, change);
        return;
      }
      if (ev.type === "gate" && typeof data.decision === "string")
        setPreliminary({ decision: data.decision as Decision, rc: Number(data.rc ?? 0) });
      const item = traceItem(ev.type, data, n++);
      if (item) setTrace((t) => [...t, item]);
      if (ev.type === "error") {
        finished = true;
        if (typeof data.error === "string") setFailure(data.error);
        setState("error");
        es.close();
      }
    };
    for (const name of EVENTS) es.addEventListener(name, onEvent as EventListener);
    es.onerror = () => {
      es.close();
      if (!finished) setState("error");
    };
    return () => es.close();
  }, [change, target, runs, reviewId, canRun, client, setFinding]);

  const running = state === "streaming" || state === "loading";
  const runAction = useMemo(
    () =>
      canRun ? (
        <Button size="sm" className="self-start" onClick={() => setRuns((r) => r + 1)}>
          Run a review
        </Button>
      ) : (
        <p className="text-sm text-ink-muted">Your role can read reviews but not start one.</p>
      ),
    [canRun],
  );
  const importedInto = Object.entries(detail.imported);
  // An iFlow package or MTA: the CPI rules and the MTA and contract diffs review it; the ABAP panels
  // (clean core, blast radius) have nothing to show.
  const abap = detail.kind === "transport";
  const iflow = detail.kind === "iflow" ? detail.objects.find((o) => o.key.startsWith("IFLW:")) : undefined;
  const core = useChangeCleanCore(change, target, abap);

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <header className="flex flex-col gap-2">
        <nav aria-label="Breadcrumb" className="text-sm text-ink-subtle">
          <Link href="/app/changes" className="hover:text-ink">
            Changes
          </Link>{" "}
          / <span className="text-ink-muted">{change}</span>
        </nav>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{detail.description}</h1>
          {exportId && outcome ? (
            <Button asChild variant="secondary" size="sm">
              <a download href={"/v1/reviews/" + encodeURIComponent(exportId) + "/evidence"}>
                Export evidence pack
              </a>
            </Button>
          ) : null}
          {canRun ? (
            <Button variant="secondary" size="sm" onClick={() => setRuns((r) => r + 1)} disabled={running}>
              <RotateCcw aria-hidden="true" />
              {running ? "Reviewing…" : "Run again"}
            </Button>
          ) : null}
        </div>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-muted">
          <span>
            <span className="font-mono">{change}</span> by {detail.author}
            {detail.ticket ? ` · ticket ${detail.ticket}` : ""} · into{" "}
            <span className="font-mono">{target}</span>
          </span>
          {detail.urgent ? <Badge tone="warn">Urgent</Badge> : null}
          {abap ? (
            <CleanCoreBadge
              level={core.data?.level}
              note={
                core.isError
                  ? noCatalog(core.error)
                    ? "the Cloudification Repository isn't loaded"
                    : "the levels couldn't be read"
                  : core.data
                    ? "it ships no use of an SAP object"
                    : "being rated"
              }
            />
          ) : (
            <Badge tone="outline">{detail.kind === "iflow" ? "iFlow package" : "MTA"}</Badge>
          )}
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Verdict
            state={state}
            outcome={outcome}
            preliminary={preliminary}
            failure={failure}
            onSelect={setFinding}
            action={runAction}
          />
          {outcome?.diffs.map((d) => (
            <ObjectDiff key={d.object} outcome={outcome} diff={d} onSelect={setFinding} />
          ))}
          {abap ? (
            <>
              <CleanCore change={change} target={target} canFix={canRun} />
              <BlastRadius
                blast={detail.blast}
                pending={Boolean(detail.blastPending)}
                change={detail.id}
                target={detail.target}
              />
            </>
          ) : null}
          <Impact change={change} target={target} />
          {abap ? <Risk change={change} target={target} /> : null}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Trace items={trace} state={state} />
          {outcome ? <FindingList outcome={outcome} onSelect={setFinding} selected={selected} /> : null}
          <BusinessChange change={change} target={target} />
          <section
            aria-labelledby="objects-title"
            className="rounded-md border border-border bg-surface shadow-sm"
          >
            <h2 id="objects-title" className="px-5 pt-5 text-base font-semibold tracking-tight">
              Objects and imports
            </h2>
            <div className="flex flex-col gap-3 px-5 py-4 text-sm">
              <ul className="flex flex-col gap-1">
                {detail.objects.map((o) => (
                  <li key={o.key} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-xs">{o.key}</span>
                    <span className="text-xs text-ink-subtle">
                      {o.op === "D" ? "deleted" : o.v ? `v${o.v}` : ""} · package {o.package}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-ink-muted">
                {!abap
                  ? "A release deploys it to each stage's tenant; it isn't imported through TMS."
                  : importedInto.length === 0
                    ? "Not imported anywhere yet."
                    : `Imported into ${importedInto.map(([sid, i]) => `${sid} (RC ${i.rc})`).join(", ")}.`}
              </p>
              {iflow ? (
                <Link
                  href={`/app/integration/iflows/${encodeURIComponent(iflow.key.slice(5))}?target=${encodeURIComponent(target)}`}
                  className="self-start text-xs text-accent-text hover:underline"
                >
                  Open the iFlow and its parameters
                </Link>
              ) : null}
            </div>
          </section>
        </div>
      </div>

      {outcome ? (
        <EvidenceDrawer
          outcome={outcome}
          selected={selected ? drawer : undefined}
          onClose={() => void setFinding(null)}
        />
      ) : null}
    </div>
  );
}

/** One object's diff: the accessible table by default, the Monaco editor on request. */
const ObjectDiff = memo(function ObjectDiff({
  outcome,
  diff,
  onSelect,
}: {
  outcome: ReviewOutcome;
  diff: ReviewOutcome["diffs"][number];
  onSelect: (s: Selected) => void;
}) {
  const [editor, setEditor] = useState(false);
  const marks = useMemo(() => markers(outcome, diff.object), [outcome, diff.object]);
  const toggle = (
    <Button variant="ghost" size="sm" onClick={() => setEditor((e) => !e)} aria-pressed={editor}>
      {editor ? <TableProperties aria-hidden="true" /> : <Code2 aria-hidden="true" />}
      {editor ? "Table view" : "Editor view"}
    </Button>
  );
  if (!editor) return <DiffWithFindings outcome={outcome} diff={diff} onSelect={onSelect} actions={toggle} />;
  return (
    <section
      aria-label={`${diff.object} in the editor`}
      className="overflow-hidden rounded-md border border-border bg-surface shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
        <h2 className="font-mono text-sm font-semibold">{diff.object}</h2>
        {toggle}
      </div>
      <MonacoDiff lines={diff.lines} marks={marks} onSelect={onSelect} />
    </section>
  );
});
