"use client";

import { Badge, Button, Panel } from "@triage/ui";
import { FileCode2, FlaskConical, History, Save, ShieldCheck } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState } from "react";
import { FormError } from "@/components/auth-shell";
import { ApiError, api } from "@/lib/client-api";
import type { PolicyBacktest, PolicyPack, PolicyTests, PolicyVersion } from "@/lib/types";

const RegoEditor = dynamic(() => import("@/components/monaco-rego"), {
  ssr: false,
  loading: () => (
    <div className="flex h-[480px] items-center justify-center rounded-md border border-border text-sm text-ink-muted">
      Loading the editor…
    </div>
  ),
});

const group = (path: string, test: boolean) =>
  path.endsWith(".json")
    ? "Configuration"
    : test
      ? "Tests"
      : path.includes("/lib/") || path.endsWith("/release.rego")
        ? "Library"
        : "Controls";
const GROUPS = ["Configuration", "Controls", "Library", "Tests"] as const;
const name = (path: string) => path.split("/").slice(-2).join("/");

function TestSummary({ tests }: { tests: PolicyTests }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={tests.ok ? "pass" : "block"}>{tests.ok ? "Tests pass" : "Tests fail"}</Badge>
        <span className="text-ink-muted">
          {tests.passed} passed, {tests.failed} failed, {tests.skipped} skipped in {tests.durationMs} ms
        </span>
      </div>
      {tests.problems.length > 0 ? (
        <ul className="list-disc pl-5 text-block">
          {tests.problems.map((p) => (
            <li key={`${p.file}:${p.line}:${p.message}`}>
              {p.file ? `${name(p.file)}${p.line ? `:${p.line}` : ""}: ` : ""}
              {p.message}
            </li>
          ))}
        </ul>
      ) : null}
      {tests.failures && tests.failures.length > 0 ? (
        <ul className="list-disc pl-5 text-block">
          {tests.failures.slice(0, 20).map((f) => (
            <li key={`${f.file}:${f.name}`}>
              <span className="font-mono">{f.name}</span> ({name(f.file)}:{f.line})
              {f.error ? `: ${f.error}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function BacktestSummary({ b }: { b: PolicyBacktest }) {
  const rules = Object.entries(b.byRule).sort((x, y) => y[1].deny - x[1].deny);
  return (
    <div className="flex flex-col gap-2 text-sm" role="status">
      <p>
        Replayed {b.decisions} {b.decisions === 1 ? "decision" : "decisions"} from {b.fromAt.slice(0, 10)} to{" "}
        {b.toAt.slice(0, 10)} in {b.durationMs} ms: <strong>{b.newlyDenied} newly denied</strong>,{" "}
        <strong>{b.newlyAllowed} newly allowed</strong>
        {b.errors > 0 ? `, ${b.errors} that couldn't be replayed` : ""}.
      </p>
      {rules.length > 0 ? (
        <p className="text-ink-muted">
          With this version the rules would deny:{" "}
          {rules
            .filter(([, n]) => n.deny > 0)
            .map(([r, n]) => `${r} ${n.deny}×`)
            .join(", ") || "nothing"}
          .
        </p>
      ) : null}
      {b.samples.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {b.samples.slice(0, 10).map((s) => (
            <li key={s.decisionId} className="text-xs">
              <Badge tone={s.after.allow ? "pass" : "block"}>
                {s.after.allow ? "now allowed" : "now denied"}
              </Badge>{" "}
              {s.point} on {s.at.slice(0, 10)}
              {s.releaseId ? (
                <>
                  {" "}
                  for{" "}
                  <Link href={`/app/releases/${s.releaseId}`} className="text-accent-text hover:underline">
                    the release
                  </Link>
                </>
              ) : null}
              {s.after.messages.length > 0 ? `: ${s.after.messages.join("; ")}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * The policy workbench (plan P9, ADR-025): the pack's files in Monaco; a change is saved as a draft
 * with the pack's tests run against it, backtested over the last 90 days' decisions, and activated
 * only while the tests pass. Without policies:write, it reads.
 */
export function PolicyWorkbench({ pack, canWrite }: { pack: PolicyPack; canWrite: boolean }) {
  const router = useRouter();
  const messageId = useId();
  const initial = pack.files.find((f) => f.path.endsWith("data.json"))?.path ?? pack.files[0]?.path ?? "";
  const [path, setPath] = useState(initial);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | "backtest" | "activate" | "draft">();
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState<PolicyVersion>();
  const [tests, setTests] = useState<PolicyTests>();
  const [backtest, setBacktest] = useState<PolicyBacktest>();
  const [note, setNote] = useState<string>();

  const file = pack.files.find((f) => f.path === path);
  const source = edits[path] ?? file?.source ?? "";
  const changed = file !== undefined && edits[path] !== undefined && edits[path] !== file.source;
  // The newest drafts after the active version: older ones were passed over.
  const draftsHere = pack.drafts
    .filter((d) => d.path === path && (file?.version == null || d.version > file.version))
    .slice(0, 3);
  const problems = useMemo(
    () =>
      (tests?.problems ?? [])
        .filter((p) => !p.file || p.file === path)
        .map((p) => ({ line: p.line, col: p.col, message: p.message })),
    [tests, path],
  );

  const run = async <T,>(what: NonNullable<typeof busy>, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(what);
    setError(undefined);
    setNote(undefined);
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ApiError && e.code === "tests_failed") {
        const t = (e.details as { tests?: PolicyTests } | undefined)?.tests;
        if (t) setTests(t);
      }
      setError(e instanceof Error ? e.message : "That didn't work.");
      return undefined;
    } finally {
      setBusy(undefined);
    }
  };

  const select = (p: string) => {
    setPath(p);
    setVersion(undefined);
    setTests(undefined);
    setBacktest(undefined);
    setError(undefined);
    setNote(undefined);
  };

  const save = () =>
    run("save", async () => {
      const v = await api<PolicyVersion>("/policies", {
        method: "POST",
        body: { path, source, ...(message.trim() ? { message: message.trim() } : {}) },
      });
      setVersion(v);
      setTests(v.tests ?? undefined);
      setBacktest(undefined);
      setNote(`Saved as draft version ${v.version}.`);
      router.refresh();
    });

  const openDraft = (id: string) =>
    run("draft", async () => {
      const v = await api<PolicyVersion>(`/policies/${id}`);
      setEdits((e) => ({ ...e, [v.path]: v.source ?? "" }));
      setVersion(v);
      setTests(v.tests ?? undefined);
      setBacktest(undefined);
    });

  const test = () =>
    run("test", async () => {
      if (!version) return;
      setTests(await api<PolicyTests>(`/policies/${version.id}/test`, { method: "POST", body: {} }));
    });

  const replay = () =>
    run("backtest", async () => {
      if (!version) return;
      setBacktest(
        await api<PolicyBacktest>(`/policies/${version.id}/backtest`, { method: "POST", body: { days: 90 } }),
      );
    });

  const activate = () =>
    run("activate", async () => {
      if (!version) return;
      const r = await api<{ version: number; packHash: string }>(`/policies/${version.id}/activate`, {
        method: "POST",
      });
      setNote(
        `Version ${r.version} is active: the release policy runs pack ${r.packHash.slice(0, 12)}… now.`,
      );
      setVersion({ ...version, status: "active" });
      setEdits((e) => {
        const { [path]: _gone, ...rest } = e;
        return rest;
      });
      router.refresh();
    });

  return (
    <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <nav aria-label="Policy files" className="flex flex-col gap-4 text-sm">
        {GROUPS.map((g) => {
          const files = pack.files.filter((f) => group(f.path, f.test) === g);
          if (files.length === 0) return null;
          return (
            <div key={g} className="flex flex-col gap-1">
              <h2 className="text-xs font-medium uppercase tracking-wide text-ink-subtle">{g}</h2>
              <ul className="flex flex-col">
                {files.map((f) => (
                  <li key={f.path}>
                    <button
                      type="button"
                      onClick={() => select(f.path)}
                      aria-current={f.path === path ? "true" : undefined}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-surface-muted aria-[current=true]:bg-accent-soft aria-[current=true]:text-accent-text"
                    >
                      <FileCode2 aria-hidden="true" className="size-3.5 shrink-0" />
                      <span className="truncate font-mono text-xs">{name(f.path)}</span>
                      {f.version ? (
                        <span className="ml-auto text-[10px] text-ink-subtle">
                          <span className="sr-only">, version {f.version}</span>
                          <span aria-hidden="true">v{f.version}</span>
                        </span>
                      ) : null}
                      {edits[f.path] !== undefined && edits[f.path] !== f.source ? (
                        <span className="text-[10px] text-warn">
                          <span className="sr-only">, </span>edited
                        </span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </nav>

      <div className="flex min-w-0 flex-col gap-4">
        <Panel
          id="editor"
          title={<span className="font-mono text-sm">{path}</span>}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {file?.builtin && !file.version ? <Badge tone="neutral">As shipped</Badge> : null}
              {file?.version ? <Badge tone="accent">Version {file.version} active</Badge> : null}
              {draftsHere.map((d) => (
                <Button
                  key={d.id}
                  size="sm"
                  variant="ghost"
                  disabled={busy !== undefined}
                  onClick={() => void openDraft(d.id)}
                >
                  Open draft v{d.version}
                </Button>
              ))}
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <RegoEditor
              path={path}
              value={source}
              onChange={(v) => setEdits((e) => ({ ...e, [path]: v }))}
              problems={problems}
              readOnly={!canWrite}
            />
            {canWrite ? (
              <div className="flex flex-col gap-2">
                <label htmlFor={messageId} className="text-xs font-medium">
                  What changes, and why (recorded with the version)
                </label>
                <input
                  id={messageId}
                  value={message}
                  maxLength={500}
                  onChange={(e) => setMessage(e.target.value)}
                  className="rounded-md border border-control-border bg-surface px-2 py-1.5 text-sm"
                />
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy !== undefined || !changed} onClick={() => void save()}>
                    <Save aria-hidden="true" />
                    {busy === "save" ? "Saving and testing…" : "Save draft and test"}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy !== undefined || !version}
                    onClick={() => void test()}
                  >
                    <FlaskConical aria-hidden="true" />
                    {busy === "test" ? "Testing…" : "Run tests"}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy !== undefined || !version}
                    onClick={() => void replay()}
                  >
                    <History aria-hidden="true" />
                    {busy === "backtest" ? "Replaying 90 days…" : "Backtest 90 days"}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy !== undefined || !version || version.status !== "draft"}
                    onClick={() => void activate()}
                  >
                    <ShieldCheck aria-hidden="true" />
                    {busy === "activate" ? "Activating…" : "Activate"}
                  </Button>
                </div>
                <p className="text-xs text-ink-muted">
                  A draft changes nothing until it's activated, and it can only be activated while the pack's
                  tests pass with it. Every step is in the audit trail.
                </p>
              </div>
            ) : (
              <p className="text-xs text-ink-muted">
                You can read the policy; admins change it. Every change is tested, backtested and audited.
              </p>
            )}
            <span role="status" className="text-sm text-pass">
              {note ?? ""}
            </span>
            <FormError message={error} />
          </div>
        </Panel>

        {tests ? (
          <Panel
            id="tests"
            title={
              version
                ? `Tests with ${version.status === "draft" ? "draft " : ""}version ${version.version}`
                : "Tests"
            }
          >
            <TestSummary tests={tests} />
          </Panel>
        ) : null}
        {backtest ? (
          <Panel id="backtest" title="Backtest">
            <BacktestSummary b={backtest} />
          </Panel>
        ) : null}
      </div>
    </div>
  );
}
