"use client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button, ErrorState, Field, Panel, SkeletonLines, Textarea } from "@triage/ui";
import { GitMerge, RefreshCw, Sparkles } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";
import { api } from "@/lib/client-api";

const Comparison = dynamic(() => import("./comparison"), {
  ssr: false,
  loading: () => <SkeletonLines lines={4} label="Loading source comparison" />,
});
const names = { auto: "Automatic", semi: "Semi-automatic", manual: "Manual", merged: "Merged" };
type Row = {
  id: string;
  revision: string;
  key: string;
  change: string;
  kind: keyof typeof names;
  stages: string[];
  reason: string;
  conflicts: number;
  canResolve: boolean;
  needsSource: boolean;
};
type Preview = Row & {
  base: string | null;
  maintenance: string | null;
  project: string | null;
  candidate: string | null;
  choices: string[];
};
type Queue = { target: string; canMerge: boolean; items: Row[] };
export function Studio() {
  const [selected, select] = useState<string>();
  const [notice, setNotice] = useState("");
  const queue = useQuery({
    queryKey: ["retrofit"],
    queryFn: () => api<Queue>("/retrofit"),
    refetchOnWindowFocus: true,
  });
  if (queue.isPending) return <SkeletonLines lines={5} label="Reading maintenance imports" />;
  if (queue.isError) return <ErrorState message={queue.error.message} onRetry={() => void queue.refetch()} />;
  const { target, items, canMerge } = queue.data;
  const row = items.find((x) => x.id === selected) ?? items[0];
  return (
    <>
      <Panel id="retrofit-queue" title="Maintenance queue">
        <div className="mb-3 flex items-center justify-between gap-3 text-sm">
          <span className="text-ink-muted">
            {items.filter((x) => x.kind !== "merged").length} pending · Project {target} (N+1)
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={queue.isFetching}
            onClick={() => void queue.refetch()}
          >
            <RefreshCw aria-hidden />
            Refresh
          </Button>
        </div>
        {items.length === 0 ? (
          <p>No maintenance transports have reached QA or production since the project started.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {items.map((x) => (
              <button
                type="button"
                key={x.id}
                aria-pressed={x.id === row?.id}
                onClick={() => {
                  select(x.id);
                  setNotice("");
                }}
                className="flex min-w-0 flex-col items-start gap-1 rounded-lg border border-border p-3 text-left text-sm hover:bg-surface-muted aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent"
              >
                <span className="font-medium">{names[x.kind]}</span>
                <span className="max-w-full truncate font-mono text-xs">{x.key}</span>
                <span className="text-xs text-ink-muted">
                  {x.change} · {x.stages.join(", ")}
                </span>
              </button>
            ))}
          </div>
        )}
      </Panel>
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {row && (
        <Review
          key={row.id + row.revision}
          row={row}
          canMerge={canMerge}
          target={target}
          onDone={async () => {
            setNotice(row.key + " is done for " + target + ".");
            await queue.refetch();
          }}
        />
      )}
    </>
  );
}

function Review({
  row,
  canMerge,
  target,
  onDone,
}: {
  row: Row;
  canMerge: boolean;
  target: string;
  onDone: () => Promise<void>;
}) {
  const path = "/retrofit/" + row.id;
  const detail = useQuery({
    queryKey: ["retrofit", row.id, row.revision],
    queryFn: () => api<Preview>(path),
  });
  const suggest = useMutation({ mutationFn: () => api<Preview>(path + "/suggest", { method: "POST" }) });
  const merge = useMutation({
    mutationFn: (p: Preview) =>
      api(path + "/merge", { method: "POST", body: { revision: p.revision, choices: p.choices } }),
    onSuccess: onDone,
  });
  const resolve = useMutation({
    mutationFn: (body: { revision: string; note: string; source?: string }) =>
      api(path + "/resolve", { method: "POST", body }),
    onSuccess: onDone,
  });
  if (detail.isPending) return <SkeletonLines lines={6} label="Checking project syntax" />;
  if (detail.isError)
    return <ErrorState message={detail.error.message} onRetry={() => void detail.refetch()} />;
  const p = suggest.data?.revision === detail.data.revision ? suggest.data : detail.data;
  const error = suggest.error ?? merge.error ?? resolve.error;
  return (
    <Panel id="retrofit-preview" title={p.key}>
      <div className="flex min-w-0 flex-col gap-4">
        <div className="text-sm">
          <strong>{names[p.kind]}</strong> · {p.reason}
        </div>
        <Comparison
          panes={[
            ["Common base", p.base],
            ["Maintenance · N", p.maintenance],
            ["Project · N+1", p.project],
          ]}
        />
        {p.candidate !== null && (
          <div>
            <h3 className="mb-2 text-sm font-medium">
              {p.kind === "merged"
                ? "Accepted revision"
                : p.choices.length
                  ? "Checked AI suggestion"
                  : "Checked merge result"}
            </h3>
            <pre className="max-h-72 overflow-auto rounded-lg bg-surface-muted p-3 font-mono text-xs leading-5">
              {p.candidate}
            </pre>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm">
            {error.message}
          </p>
        )}
        {canMerge && p.kind === "manual" && p.conflicts > 0 && (
          <Button
            className="self-start"
            variant="secondary"
            disabled={suggest.isPending}
            onClick={() => suggest.mutate()}
          >
            <Sparkles aria-hidden />
            {suggest.isPending ? "Checking suggestion…" : "Suggest a resolution"}
          </Button>
        )}
        {canMerge && p.kind !== "manual" && p.kind !== "merged" && p.candidate !== null && (
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={merge.isPending || merge.isSuccess} onClick={() => merge.mutate(p)}>
              <GitMerge aria-hidden />
              {merge.isPending ? "Checking merge…" : "Merge into " + target}
            </Button>
            <span className="text-xs text-ink-muted">abaplint passed in the project context.</span>
          </div>
        )}
        {canMerge && p.kind === "manual" && p.canResolve && (
          <form
            className="flex flex-col gap-3 border-t border-border pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const note = String(f.get("note") ?? "");
              // Text areas change line ends. Keep the ones the project uses.
              const text = String(f.get("source") ?? "").replaceAll("\r\n", "\n");
              const source = p.project?.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text;
              resolve.mutate({ revision: p.revision, note, ...(p.needsSource ? { source } : {}) });
            }}
          >
            <h3 className="text-sm font-medium">Handled by hand</h3>
            <p className="text-sm text-ink-muted">
              Record this once the change is dealt with in {target}. Later transports for the object then
              continue from here.
            </p>
            {p.needsSource && (
              <Field
                label={"Source in " + target + " after your work"}
                hint="Leave it as it is if the project needs no change."
              >
                {(f) => (
                  <Textarea
                    {...f}
                    name="source"
                    rows={10}
                    required
                    spellCheck={false}
                    className="font-mono text-xs"
                    defaultValue={p.project ?? ""}
                  />
                )}
              </Field>
            )}
            <Field label="What was done">
              {(f) => <Textarea {...f} name="note" rows={2} minLength={10} maxLength={500} required />}
            </Field>
            <Button
              className="self-start"
              type="submit"
              variant="secondary"
              disabled={resolve.isPending || resolve.isSuccess}
            >
              {resolve.isPending ? "Recording…" : "Mark as handled"}
            </Button>
          </form>
        )}
      </div>
    </Panel>
  );
}
