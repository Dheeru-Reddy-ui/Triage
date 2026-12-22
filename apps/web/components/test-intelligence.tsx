"use client";

import { useQuery } from "@tanstack/react-query";
import { Button, Panel } from "@triage/ui";
import { useState } from "react";
import { api } from "@/lib/client-api";

type Test = { id: string; title: string; path: string[]; kind: string };
type Suite = {
  tests: Test[];
  total: number;
  iflows: string[];
  skeletons: { method: string; object: string; code: string; issues: string[] }[];
};
type Evidence = {
  manifestHash: string;
  tracked: boolean;
  canImport: boolean;
  tests: Test[];
  report: null | { id: string; revision: number; format: string; runs: { test: string; result: string }[] };
};
const message = (e: unknown) => (e instanceof Error ? e.message : "Request failed");

function TestList({ tests, results }: { tests: Test[]; results?: Map<string, string> }) {
  return tests.length ? (
    <ul className="divide-y divide-border">
      {tests.map((t) => (
        <li className="flex flex-wrap items-baseline justify-between gap-2 py-2" key={t.id}>
          <div className="min-w-0 break-words">
            <span className="font-medium">{t.title}</span>
            <p className="font-mono text-xs text-ink-muted">{t.id}</p>
            <p className="mt-1 text-xs text-ink-muted">{t.path.join(" → ")}</p>
          </div>
          <span className="text-xs font-medium">
            {results
              ? (results.get(t.id) ?? "Missing")
              : t.kind === "business"
                ? "Business process"
                : "ABAP Unit"}
          </span>
        </li>
      ))}
    </ul>
  ) : (
    <p>No mapped tests found. Check coverage before signing off.</p>
  );
}

function Regression({ iflow, change }: { iflow: string; change: string }) {
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function generate(file: File) {
    setError("");
    setResult("");
    setBusy(true);
    try {
      if (file.size > 1048576) throw new Error("Choose a file under 1 MiB.");
      const samples: unknown = JSON.parse(await file.text());
      const data = await api("/changes/" + encodeURIComponent(change) + "/regression-cases", {
        method: "POST",
        body: { iflow, samples },
      });
      setResult(JSON.stringify(data, null, 2));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="border-t border-border pt-3">
      <summary className="cursor-pointer font-medium">Generate regression cases for {iflow}</summary>
      <p className="my-2 text-xs text-ink-muted">
        Use sanitized recordings only. Remove credentials and customer data. TRiage checks exact status and
        response body in the generated cases. It does not call your tenant.
      </p>
      <pre className="overflow-auto text-xs">
        {
          '[{"request":{"method":"POST","path":"/prices","body":"{}"},\n  "response":{"status":200,"body":"OK"}}]'
        }
      </pre>
      <label className="my-3 flex flex-col gap-1 text-xs">
        Recorded samples (JSON)
        <input
          type="file"
          accept=".json"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void generate(file);
            e.target.value = "";
          }}
        />
      </label>
      {error ? <p role="alert">{error}</p> : null}
      {result ? (
        <a
          className="text-accent-text underline"
          download="cpi-regression.json"
          href={"data:application/json;charset=utf-8," + encodeURIComponent(result)}
        >
          Download regression cases
        </a>
      ) : null}
    </details>
  );
}

export function ChangeTests({ change, target }: { change: string; target: string }) {
  const { data, error } = useQuery({
    queryKey: ["impact", change, target],
    queryFn: () =>
      api<Suite | { pending: true }>(
        "/changes/" + encodeURIComponent(change) + "/impacted-tests?target=" + encodeURIComponent(target),
      ),
    refetchInterval: (q) => (q.state.data && "pending" in q.state.data ? 2000 : false),
    staleTime: 60000,
  });
  return (
    <Panel id="test-impact" title="Test impact">
      <div className="flex min-w-0 flex-col gap-3 text-sm">
        {error ? (
          <p role="alert">{error.message}</p>
        ) : !data || "pending" in data ? (
          <p>Finding affected tests…</p>
        ) : (
          <>
            <p className="font-medium">
              Run {data.tests.length} of {data.total} tests for {target}
            </p>
            <TestList tests={data.tests} />
            {data.skeletons.map((s) => (
              <details key={s.object + s.method} className="border-t border-border pt-3">
                <summary className="cursor-pointer break-words font-medium">ABAP Unit · {s.method}</summary>
                <p className="my-2 text-xs text-ink-muted">
                  {s.issues.length
                    ? s.issues.join(" · ")
                    : "Syntax checked. Replace the failing assertion before running."}
                </p>
                <pre className="overflow-auto rounded-md border border-border p-3 text-xs">{s.code}</pre>
                {!s.issues.length ? (
                  <a
                    download="testclasses.abap"
                    className="text-xs text-accent-text underline"
                    href={"data:text/plain;charset=utf-8," + encodeURIComponent(s.code)}
                  >
                    Download skeleton
                  </a>
                ) : null}
              </details>
            ))}
            {data.iflows.map((f) => (
              <Regression key={f} iflow={f} change={change} />
            ))}
          </>
        )}
      </div>
    </Panel>
  );
}

export function useTestEvidence(id: string, enabled = true) {
  return useQuery({
    queryKey: ["release-tests", id],
    enabled,
    queryFn: () => api<Evidence>("/releases/" + id + "/tests"),
    staleTime: 0,
  });
}

export function ReleaseTests({
  id,
  approved,
}: {
  id: string;
  approved?: Array<{ test: string; result: string }> | undefined;
}) {
  const { data, error, refetch } = useTestEvidence(id);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const results = new Map((approved ?? data?.report?.runs ?? []).map((r) => [r.test, r.result]));
  const passed = data?.tests.filter((t) => results.get(t.id) === "passed").length ?? 0;
  async function upload(file: File) {
    if (!data) return;
    setBusy(true);
    setProblem("");
    try {
      if (file.size > 1048576 || !/\.(csv|xml)$/i.test(file.name))
        throw new Error("Choose a CSV or XML report up to 1 MiB.");
      await api("/test-evidence", {
        method: "POST",
        body: {
          releaseId: id,
          manifestHash: data.manifestHash,
          revision: data.report?.revision ?? 0,
          format: /\.csv$/i.test(file.name) ? "csv" : "junit",
          source: await file.text(),
        },
      });
      await refetch();
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel id="release-tests" title="Required tests">
      <div className="flex flex-col gap-3 text-sm">
        {error ? (
          <p role="alert">{error.message}</p>
        ) : !data ? (
          <p>Loading test results…</p>
        ) : (
          <>
            {data.tracked ? (
              <>
                <p role="status" className="font-medium">
                  {passed} of {data.tests.length} required tests passed
                </p>
                <TestList tests={data.tests} results={results} />
              </>
            ) : (
              <p>No test snapshot for this release.</p>
            )}
            {data.report ? (
              <p className="text-xs text-ink-muted">
                Report {data.report.revision} · {data.report.format.toUpperCase()} · {data.report.runs.length}{" "}
                results
              </p>
            ) : null}
            {data.canImport ? (
              <>
                <p className="text-xs text-ink-muted">
                  Match each test ID to a JUnit testcase name or a CSV row with columns test,result. Use
                  passed, failed or skipped. A new report replaces the entire previous revision for approval.
                </p>
                <label className="flex flex-col gap-2 text-xs font-medium">
                  Import test results
                  <input
                    type="file"
                    accept=".xml,.csv"
                    disabled={busy}
                    className="max-w-full file:mr-2 file:rounded-md file:border file:border-control-border file:px-3 file:py-1.5"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void upload(file);
                      e.target.value = "";
                    }}
                  />
                </label>
              </>
            ) : null}
            {problem ? <p role="alert">{problem}</p> : null}
            <Button
              variant="secondary"
              size="sm"
              className="self-start"
              disabled={busy}
              onClick={() => void refetch()}
            >
              Refresh results
            </Button>
          </>
        )}
      </div>
    </Panel>
  );
}
