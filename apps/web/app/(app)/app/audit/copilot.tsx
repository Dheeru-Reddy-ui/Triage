"use client";

import { Badge, Button, Panel } from "@triage/ui";
import { MessageSquareText } from "lucide-react";
import Link from "next/link";
import { type FormEvent, Fragment, type ReactNode, useId, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { api } from "@/lib/client-api";
import type { CopilotExamples, CopilotResult } from "@/lib/types";

type Answered = Extract<CopilotResult, { status: "answered" }>;

const MODEL_NOTE: Record<CopilotExamples["model"], string> = {
  own: "Other questions go to your workspace's own model.",
  shared: "Other questions go to the shared model, within the workspace's AI runs for the day.",
  none: "This workspace has no model: the copilot answers the example questions.",
};

/** A cell's value as text: times as they are, JSON compact, nothing as a dash. */
function show(v: unknown): string {
  if (v === null || v === undefined || v === "") return "–";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** The answer with each [n] a link to its row. */
function withCitations(text: string, rows: number): ReactNode[] {
  // Each part is keyed by where it starts in the text, which is unique and stable for the text.
  let at = 0;
  return text.split(/(\[\d+\])/).map((part) => {
    const key = `${at}`;
    at += part.length;
    const n = /^\[(\d+)\]$/.exec(part)?.[1];
    if (!n || Number(n) > rows) return <Fragment key={key}>{part}</Fragment>;
    return (
      <a key={key} href={`#copilot-row-${n}`} className="font-medium text-accent-text hover:underline">
        [{n}]
      </a>
    );
  });
}

function Rows({ r }: { r: Answered }) {
  const refs = new Map(r.refs.map((x) => [x.n, x]));
  if (r.rows.length === 0) return <p className="text-sm text-ink-muted">The query returned no rows.</p>;
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-left text-xs">
        <caption className="sr-only">The rows the answer cites</caption>
        <thead className="bg-surface-muted text-ink-muted">
          <tr>
            <th scope="col" className="px-2 py-1.5 font-medium">
              #
            </th>
            {r.columns.map((c) => (
              <th key={c} scope="col" className="px-2 py-1.5 font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {r.rows.map((row, i) => {
            const n = i + 1;
            const ref = refs.get(n);
            return (
              <tr key={n} id={`copilot-row-${n}`} className="target:bg-accent-soft">
                <th
                  scope="row"
                  className="whitespace-nowrap px-2 py-1.5 font-mono font-normal text-ink-muted"
                >
                  {ref?.release ? (
                    <Link href={`/app/releases/${ref.release}`} className="text-accent-text hover:underline">
                      [{n}]
                    </Link>
                  ) : ref?.seq !== undefined ? (
                    <Link
                      href={`/app/audit?before=${ref.seq + 1}#event-${ref.seq}`}
                      className="text-accent-text hover:underline"
                    >
                      [{n}]
                    </Link>
                  ) : (
                    `[${n}]`
                  )}
                </th>
                {r.columns.map((c) => (
                  <td key={c} className="max-w-80 truncate px-2 py-1.5 font-mono" title={show(row[c])}>
                    {show(row[c])}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The audit copilot (plan P9, ADR-026): a question becomes one read-only query over the workspace's
 * records, and the answer cites the rows it rests on. The SQL is shown with every answer.
 */
export function Copilot({ examples, model }: CopilotExamples) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<CopilotResult>();
  const id = useId();

  const ask = async (q: string) => {
    setQuestion(q);
    setBusy(true);
    setError(undefined);
    try {
      setResult(await api<CopilotResult>("/audit/copilot", { method: "POST", body: { question: q } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The copilot didn't answer.");
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (question.trim().length >= 3) void ask(question.trim());
  };

  return (
    <Panel id="copilot" title="Ask the audit trail">
      <div className="flex flex-col gap-4">
        <form onSubmit={submit} className="flex flex-col gap-2">
          <label htmlFor={id} className="text-sm font-medium">
            Question
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id={id}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              maxLength={500}
              placeholder="Which approvals weren't signed with a passkey?"
              className="min-w-0 flex-1 rounded-md border border-control-border bg-surface px-3 py-2 text-sm"
            />
            <Button type="submit" disabled={busy || question.trim().length < 3}>
              <MessageSquareText aria-hidden="true" />
              {busy ? "Asking…" : "Ask"}
            </Button>
          </div>
          <p className="text-xs text-ink-muted">
            The copilot reads this workspace's records with one read-only query and cites the rows it answers
            from. {MODEL_NOTE[model]} Every question is recorded in the audit log.
          </p>
        </form>

        <fieldset className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0">
          <legend className="sr-only">Example questions</legend>
          {examples.map((e) => (
            <Button
              key={e.id}
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => void ask(e.question)}
            >
              {e.question}
            </Button>
          ))}
        </fieldset>

        <FormError message={error} />
        <div aria-live="polite" className="flex flex-col gap-3">
          {result?.status === "refused" ? (
            <div className="rounded-md border border-border bg-surface-muted p-3 text-sm">
              <p className="font-medium">The copilot can't answer that.</p>
              <p className="text-ink-muted">It says: {result.reason}.</p>
              {result.sql ? (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-ink-muted">
                    The query it refused to run
                  </summary>
                  <pre className="mt-1 overflow-x-auto whitespace-pre-wrap font-mono text-xs">
                    {result.sql}
                  </pre>
                </details>
              ) : null}
            </div>
          ) : null}
          {result?.status === "answered" ? (
            <>
              <section aria-label="Answer" className="flex flex-col gap-2">
                <p className="text-sm leading-relaxed">
                  {withCitations(result.answer.text, result.rows.length)}
                </p>
                <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                  <Badge tone="neutral">
                    {result.via === "template"
                      ? "Answered from a template"
                      : `Query by ${result.model?.provider ?? "a model"}/${result.model?.model ?? ""}`}
                  </Badge>
                  {result.answer.by === "rows" ? (
                    <span>
                      The model's summary cited rows it wasn't given, so it was dropped: these are the rows.
                    </span>
                  ) : null}
                  <span>
                    {result.rows.length}
                    {result.truncated ? "+" : ""} {result.rows.length === 1 ? "row" : "rows"} from{" "}
                    {result.views.join(", ")} in {result.ms} ms
                  </span>
                </div>
                {result.explanation ? <p className="text-xs text-ink-muted">{result.explanation}</p> : null}
                <details>
                  <summary className="cursor-pointer text-xs text-ink-muted">The SQL it ran</summary>
                  <pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded-md bg-surface-muted p-2 font-mono text-xs">
                    {result.sql}
                  </pre>
                </details>
              </section>
              <Rows r={result} />
            </>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}
