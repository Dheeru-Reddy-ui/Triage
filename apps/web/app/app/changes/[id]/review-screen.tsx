"use client";

import { Badge, Button, Card, CardContent, CardHeader, CardTitle, cn, StatusPill } from "@triage/ui";
import { useEffect, useMemo, useState } from "react";
import {
  type AiFinding,
  type DiffLine,
  type GateFinding,
  markers,
  type ReviewOutcome,
  type Severity,
  type TraceItem,
  traceItem,
} from "@/lib/review";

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

const RC_MEANING: Record<number, string> = {
  0: "imports cleanly",
  4: "imports with warnings",
  8: "activation errors: the import breaks objects in the target",
  12: "the import cannot run",
};

const PROBLEM: Record<string, string> = {
  malformed: "not a valid citation",
  unknown_object: "names an object outside the change",
  out_of_range: "points past the end of the object",
  not_shown: "cites lines the agent was never shown",
  unknown_tool_result: "cites a tool result that does not exist",
  text_mismatch: "the cited lines don't mention what the claim names",
};

const sevTone = (s: Severity) => (s === "BLOCK" ? "block" : s === "WARN" ? "warn" : "neutral");
const dot = (s: Severity) =>
  s === "BLOCK" ? "bg-block-solid" : s === "WARN" ? "bg-warn-solid" : "bg-ink-subtle";

export interface ChangeInfo {
  id: string;
  author: string;
  ticket?: string;
  description: string;
  targetRole?: string;
}

type Selected = { kind: "gate"; index: number } | { kind: "ai"; index: number };

/**
 * `reviewId`: open that stored review (from the history) instead of starting one; "Run again" still
 * starts a fresh review for people who may.
 */
export function ReviewScreen({
  change,
  target,
  info,
  reviewId,
}: {
  change: string;
  target: string;
  info: ChangeInfo;
  reviewId?: string | undefined;
}) {
  const [trace, setTrace] = useState<TraceItem[]>([]);
  const [outcome, setOutcome] = useState<ReviewOutcome>();
  const [status, setStatus] = useState<"running" | "done" | "error">("running");
  const [failure, setFailure] = useState<string>();
  const [selected, setSelected] = useState<Selected>();
  const [runs, setRuns] = useState(0);

  useEffect(() => {
    void runs;
    setTrace([]);
    setOutcome(undefined);
    setSelected(undefined);
    setStatus("running");
    setFailure(undefined);
    if (reviewId && runs === 0) {
      const ctl = new AbortController();
      fetch(`/v1/reviews/${encodeURIComponent(reviewId)}`, { signal: ctl.signal })
        .then(async (res) => {
          const body = (await res.json()) as ReviewOutcome & { error?: string };
          if (!res.ok) throw new Error(body.error ?? `the API answered ${res.status}`);
          setOutcome(body);
          setTrace([
            {
              key: "stored",
              kind: "check",
              title: "Stored review",
              detail: "Opened from the history. Run again starts a new review.",
            },
          ]);
          setStatus("done");
        })
        .catch((err: Error) => {
          if (err.name === "AbortError") return;
          setFailure(err.message);
          setStatus("error");
        });
      return () => ctl.abort();
    }
    const es = new EventSource(
      `/api/reviews/stream?change=${encodeURIComponent(change)}&target=${encodeURIComponent(target)}`,
    );
    let n = 0;
    let finished = false;
    const onEvent = (ev: MessageEvent<string>) => {
      const data = JSON.parse(ev.data) as Record<string, unknown>;
      if (ev.type === "result") {
        finished = true;
        setOutcome(data as unknown as ReviewOutcome);
        setStatus("done");
        es.close();
        return;
      }
      const item = traceItem(ev.type, data, n++);
      if (item) setTrace((t) => [...t, item]);
      if (ev.type === "error") {
        finished = true;
        if (typeof data.error === "string") setFailure(data.error);
        setStatus("error");
        es.close();
      }
    };
    for (const name of EVENTS) es.addEventListener(name, onEvent as EventListener);
    es.onerror = () => {
      es.close();
      if (!finished) setStatus("error");
    };
    return () => es.close();
  }, [change, target, runs, reviewId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelected(undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-6 px-6 py-8">
      <header className="flex flex-col gap-2">
        <nav aria-label="Breadcrumb" className="text-sm text-ink-subtle">
          <a href="/app/changes" className="hover:text-ink">
            Changes
          </a>{" "}
          / <span className="text-ink-muted">{change}</span>
        </nav>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{info.description}</h1>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setRuns((r) => r + 1)}
            disabled={status === "running"}
          >
            {status === "running" ? "Reviewing…" : "Run again"}
          </Button>
        </div>
        <p className="text-sm text-ink-muted">
          <span className="font-mono">{change}</span> by {info.author}
          {info.ticket ? ` · ticket ${info.ticket}` : ""} · into <span className="font-mono">{target}</span>
          {info.targetRole ? ` (${info.targetRole})` : ""}
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Verdict outcome={outcome} status={status} failure={failure} onSelect={setSelected} />
          {outcome?.diffs.map((d) => (
            <DiffCard key={d.object} outcome={outcome} diff={d} onSelect={setSelected} />
          ))}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Trace items={trace} status={status} />
          {outcome ? <Findings outcome={outcome} onSelect={setSelected} selected={selected} /> : null}
        </div>
      </div>

      {outcome && selected ? (
        <EvidenceDrawer outcome={outcome} selected={selected} onClose={() => setSelected(undefined)} />
      ) : null}
    </main>
  );
}

function Verdict({
  outcome,
  status,
  failure,
  onSelect,
}: {
  outcome?: ReviewOutcome | undefined;
  status: string;
  /** The server's reason when it refused or stopped the review. */
  failure?: string | undefined;
  onSelect: (s: Selected) => void;
}) {
  if (!outcome)
    return (
      <Card aria-busy={status === "running"}>
        <CardHeader>
          <CardTitle>Verdict</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-ink-muted">
          {status === "error"
            ? failure
              ? `The review didn't run: ${failure}.`
              : "The review could not finish. The API may be down; try again."
            : "The checks run first, then the agent reads the change. The trace on the right is live."}
        </CardContent>
      </Card>
    );
  const ai = outcome.ai;
  const reasons: Array<{ sel: Selected; severity: Severity; text: string }> = [
    ...outcome.gate.findings
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => f.severity !== "INFO")
      .map(({ f, i }) => ({
        sel: { kind: "gate" as const, index: i },
        severity: f.severity,
        text: `${f.message}${f.object ? ` (${f.object}${f.line ? `:${f.line}` : ""})` : ""}`,
      })),
    ...(ai.source === "agent"
      ? ai.findings.map((f, i) => ({
          sel: { kind: "ai" as const, index: i },
          severity: f.severity,
          text: f.message,
        }))
      : []),
  ]
    .sort((a, b) => Number(b.severity === "BLOCK") - Number(a.severity === "BLOCK"))
    .slice(0, 3);
  return (
    <Card aria-label="Verdict">
      <CardHeader className="flex-row flex-wrap items-center gap-3">
        <StatusPill decision={outcome.decision} needsHuman={outcome.needsHuman} variant="solid" />
        <span className="text-sm text-ink-muted">
          Predicted import return code <span className="font-mono font-semibold text-ink">{outcome.rc}</span>:{" "}
          {RC_MEANING[outcome.rc] ?? ""}
        </span>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-ink-muted">{outcome.basis}</p>
        {outcome.flags.length > 0 ? (
          <p className="rounded-sm border border-warn-soft bg-warn-soft px-3 py-2 text-sm text-warn">
            Text in {outcome.flags.map((f) => f.where).join(", ")} tries to instruct the reviewer. It was
            treated as data; the decision is unaffected.
          </p>
        ) : null}
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">Explanation</h3>
          {ai.source === "agent" ? (
            <p className="text-sm">{ai.answer.summary}</p>
          ) : (
            <>
              <Badge tone="outline" className="self-start">
                {ai.banner}
              </Badge>
              <p className="text-sm">{ai.summary}</p>
            </>
          )}
        </div>
        {reasons.length > 0 ? (
          <div className="flex flex-col gap-1">
            <h3 className="text-sm font-semibold">Top reasons</h3>
            <ul className="flex flex-col gap-1">
              {reasons.map((r) => (
                <li key={`${r.sel.kind}-${r.sel.index}`}>
                  <button
                    type="button"
                    onClick={() => onSelect(r.sel)}
                    className="flex w-full items-start gap-2 rounded-sm px-1 py-0.5 text-left text-sm hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <Badge tone={sevTone(r.severity)}>{r.severity}</Badge>
                    <span>{r.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <ModelLine outcome={outcome} />
      </CardContent>
    </Card>
  );
}

function ModelLine({ outcome }: { outcome: ReviewOutcome }) {
  const ai = outcome.ai;
  if (ai.source !== "agent")
    return (
      <p className="text-xs text-ink-subtle">
        No model answered{ai.reason ? `: ${ai.reason}` : ""}. Review took {outcome.durationMs} ms.
      </p>
    );
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 text-xs text-ink-subtle">
      <dt>Model</dt>
      <dd className="font-mono text-ink-muted">
        {ai.model} via {ai.provider} ({ai.lab})
      </dd>
      <dt>Prompt</dt>
      <dd className="font-mono text-ink-muted">
        {ai.prompt.id} v{ai.prompt.version} · {ai.prompt.hash.slice(0, 12)}
      </dd>
      <dt>Run</dt>
      <dd className="text-ink-muted">
        {ai.steps} steps · {ai.usage.calls} calls{ai.cached ? " · replayed from cache" : ""} · confidence{" "}
        {ai.confidence.toFixed(2)}
        {ai.abstained ? " (abstained)" : ""} · {(outcome.durationMs / 1000).toFixed(1)} s
      </dd>
      <dt>Cost</dt>
      <dd className="text-ink-muted">${ai.costUsd.toFixed(2)} (free models)</dd>
    </dl>
  );
}

function Trace({ items, status }: { items: TraceItem[]; status: string }) {
  const tone: Record<string, string> = {
    pass: "border-pass",
    warn: "border-warn",
    block: "border-block",
    accent: "border-accent",
    neutral: "border-border",
  };
  return (
    <Card aria-label="Live trace">
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>Live trace</CardTitle>
        <span className="text-xs text-ink-subtle" aria-live="polite">
          {status === "running" ? "streaming…" : status === "error" ? "stopped" : `${items.length} events`}
        </span>
      </CardHeader>
      <CardContent>
        <ol className="flex flex-col gap-2" aria-live="polite">
          {items.map((t) => (
            <li key={t.key} className={cn("border-l-2 pl-3", tone[t.tone ?? "neutral"])}>
              <p className="text-sm font-medium">{t.title}</p>
              {t.detail ? <p className="text-xs break-words text-ink-subtle">{t.detail}</p> : null}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function visibleLines(lines: DiffLine[], marked: Map<number, unknown>, context = 3): Array<DiffLine | "gap"> {
  if (lines.length <= 120) return lines;
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (l.op === " " && !(l.newLine && marked.has(l.newLine))) return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep.add(k);
  });
  const out: Array<DiffLine | "gap"> = [];
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (last >= 0 && i !== last + 1) out.push("gap");
    out.push(lines[i] as DiffLine);
    last = i;
  }
  return out;
}

function DiffCard({
  outcome,
  diff,
  onSelect,
}: {
  outcome: ReviewOutcome;
  diff: ReviewOutcome["diffs"][number];
  onSelect: (s: Selected) => void;
}) {
  const marks = useMemo(() => markers(outcome, diff.object), [outcome, diff.object]);
  const rows = visibleLines(diff.lines, marks);
  const added = diff.lines.filter((l) => l.op === "+").length;
  const removed = diff.lines.filter((l) => l.op === "-").length;
  return (
    <Card aria-label={`Diff of ${diff.object}`}>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="font-mono text-sm">{diff.object}</CardTitle>
        <span className="text-xs text-ink-subtle">
          {diff.before === undefined ? "new" : `v${diff.before}`} → v{diff.after} · +{added} −{removed}
        </span>
      </CardHeader>
      <CardContent className="overflow-x-auto px-0 pb-2">
        <table className="w-full border-collapse font-mono text-xs leading-5">
          <tbody>
            {rows.map((row, i) =>
              row === "gap" ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: gaps have no identity of their own
                <tr key={`gap-${i}`}>
                  <td colSpan={4} className="bg-surface-muted px-3 text-ink-subtle">
                    ⋯
                  </td>
                </tr>
              ) : (
                <tr
                  key={`${row.op}${row.oldLine ?? ""}-${row.newLine ?? ""}`}
                  className={cn(row.op === "+" && "bg-pass-soft", row.op === "-" && "bg-block-soft")}
                >
                  <td className="w-8 px-1 text-center align-top">
                    {row.newLine && marks.get(row.newLine)
                      ? marks.get(row.newLine)?.map((m) => {
                          const [kind, index] = m.id.split("-");
                          return (
                            <button
                              key={m.id}
                              type="button"
                              aria-label={`${m.severity} finding on line ${row.newLine}`}
                              onClick={() => onSelect({ kind: kind as "gate" | "ai", index: Number(index) })}
                              className={cn("mx-px inline-block size-2.5 rounded-full", dot(m.severity))}
                            />
                          );
                        })
                      : null}
                  </td>
                  <td className="w-10 pr-2 text-right align-top text-ink-subtle select-none">
                    {row.oldLine ?? ""}
                  </td>
                  <td className="w-10 pr-2 text-right align-top text-ink-subtle select-none">
                    {row.newLine ?? ""}
                  </td>
                  <td className="pr-4 whitespace-pre">
                    <span className="select-none text-ink-subtle">{row.op === " " ? " " : row.op} </span>
                    {row.text}
                    {row.hints ? (
                      <span className="ml-3 font-sans text-[10px] text-accent-text">
                        {row.hints.join(", ")}
                      </span>
                    ) : null}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function Findings({
  outcome,
  onSelect,
  selected,
}: {
  outcome: ReviewOutcome;
  onSelect: (s: Selected) => void;
  selected?: Selected | undefined;
}) {
  const ai = outcome.ai.source === "agent" ? outcome.ai : undefined;
  const item = (sel: Selected, severity: Severity, title: string, where: string, body: string) => (
    <li key={`${sel.kind}-${sel.index}`}>
      <button
        type="button"
        onClick={() => onSelect(sel)}
        aria-pressed={selected?.kind === sel.kind && selected.index === sel.index}
        className="flex w-full flex-col gap-0.5 rounded-sm px-2 py-1.5 text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-focus aria-pressed:bg-accent-soft"
      >
        <span className="flex items-center gap-2 text-sm font-medium">
          <Badge tone={sevTone(severity)}>{severity}</Badge>
          {title}
        </span>
        {where ? <span className="font-mono text-xs text-ink-subtle">{where}</span> : null}
        <span className="text-xs text-ink-muted">{body}</span>
      </button>
    </li>
  );
  return (
    <Card aria-label="Findings">
      <CardHeader>
        <CardTitle>Findings</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <section>
          <h3 className="mb-1 text-xs font-semibold tracking-wide text-ink-subtle uppercase">
            Deterministic checks ({outcome.gate.findings.length})
          </h3>
          <ul className="flex flex-col">
            {outcome.gate.findings.map((f, i) =>
              item(
                { kind: "gate", index: i },
                f.severity,
                f.check,
                f.object ? `${f.object}${f.line ? `:${f.line}` : ""}` : "",
                f.message,
              ),
            )}
          </ul>
        </section>
        <section>
          <h3 className="mb-1 text-xs font-semibold tracking-wide text-ink-subtle uppercase">
            AI review ({ai ? ai.findings.length : "unavailable"})
          </h3>
          {ai ? (
            <>
              <ul className="flex flex-col">
                {ai.findings.map((f, i) =>
                  item({ kind: "ai", index: i }, f.severity, f.category, f.citations.join(", "), f.message),
                )}
              </ul>
              {ai.droppedClaims > 0 ? (
                <p className="mt-1 text-xs text-ink-subtle">
                  {ai.droppedClaims} claim(s) dropped: no citation held when the validator re-read it.
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-ink-subtle">The deterministic checks decided alone.</p>
          )}
        </section>
      </CardContent>
    </Card>
  );
}

function codeAround(outcome: ReviewOutcome, object: string | undefined, from: number, to = from): DiffLine[] {
  const diff = outcome.diffs.find((d) => d.object === object);
  if (!diff) return [];
  return diff.lines.filter((l) => l.newLine !== undefined && l.newLine >= from - 2 && l.newLine <= to + 2);
}

function Code({ lines, from, to }: { lines: DiffLine[]; from: number; to: number }) {
  if (lines.length === 0) return null;
  return (
    <pre className="overflow-x-auto rounded-sm bg-surface-muted p-2 font-mono text-xs leading-5">
      {lines.map((l) => (
        <div
          key={l.newLine}
          className={cn((l.newLine ?? 0) >= from && (l.newLine ?? 0) <= to && "bg-accent-soft font-semibold")}
        >
          <span className="mr-3 inline-block w-8 text-right text-ink-subtle select-none">{l.newLine}</span>
          {l.text}
        </div>
      ))}
    </pre>
  );
}

function EvidenceDrawer({
  outcome,
  selected,
  onClose,
}: {
  outcome: ReviewOutcome;
  selected: Selected;
  onClose: () => void;
}) {
  const ai = outcome.ai.source === "agent" ? outcome.ai : undefined;
  let body: React.ReactNode;
  let title: string;
  if (selected.kind === "gate") {
    const f = outcome.gate.findings[selected.index] as GateFinding | undefined;
    title = f ? `${f.check}${f.rule ? ` · ${f.rule}` : ""}` : "Finding";
    body = f ? (
      <>
        <p className="text-sm">{f.message}</p>
        <p className="text-xs text-ink-subtle">
          Deterministic check, policy v1{f.ref ? ` · see ${f.ref}` : ""}. Rules decide: nothing can lower
          this.
        </p>
        {f.line ? <Code lines={codeAround(outcome, f.object, f.line)} from={f.line} to={f.line} /> : null}
      </>
    ) : null;
  } else {
    const f = ai?.findings[selected.index] as AiFinding | undefined;
    title = f ? `${f.category} · AI finding` : "AI finding";
    const check = outcome.verification?.checks.find((c) => c.claim === f?.message);
    body = f ? (
      <>
        <p className="text-sm">{f.message}</p>
        <ul className="flex flex-col gap-3">
          {f.verdicts.map((v) => {
            const m = /^([A-Z0-9]{4}:[A-Z0-9_/]+):(\d+)(?:-(\d+))?$/i.exec(v.citation);
            const from = Number(m?.[2] ?? 0);
            const to = Number(m?.[3] ?? m?.[2] ?? 0);
            return (
              <li key={v.citation} className="flex flex-col gap-1">
                <span className="flex items-center gap-2">
                  <span className="font-mono text-xs">{v.citation}</span>
                  <Badge tone={v.ok ? "pass" : "block"}>
                    {v.ok ? "re-read: holds" : `dropped: ${PROBLEM[v.problem ?? ""] ?? v.problem}`}
                  </Badge>
                </span>
                {m ? (
                  <Code lines={codeAround(outcome, m[1]?.toUpperCase(), from, to)} from={from} to={to} />
                ) : null}
              </li>
            );
          })}
        </ul>
        {check ? (
          <p className="text-xs text-ink-muted">
            Verifier {check.model} ({check.lab}): {check.agrees ? "agrees" : "disagrees"}. {check.reason}
          </p>
        ) : null}
      </>
    ) : null;
  }
  return (
    <aside
      aria-label="Evidence"
      className="fixed inset-y-0 right-0 z-20 flex w-full max-w-md flex-col gap-3 overflow-y-auto border-l border-border bg-surface p-5 shadow-lg"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close evidence">
          Close
        </Button>
      </div>
      {body}
    </aside>
  );
}
