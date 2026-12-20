"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Input,
  Panel,
  Select,
  SkeletonLines,
  StatusPill,
  severityTone,
} from "@triage/ui";
import { ArrowLeftRight, Pencil, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { parseAsString, useQueryState } from "nuqs";
import { type FormEvent, useId, useState } from "react";
import { ApiError, api } from "@/lib/client-api";
import { invalidateIntegration, keys, useIflow } from "@/lib/queries";
import type { IflowDetail, ParameterCell, ParameterKind } from "@/lib/types";

const KIND_WORDS: Record<ParameterKind, string> = {
  endpoint: "URL",
  host: "host",
  path: "path",
  name: "name",
  number: "number",
  flag: "switch",
  credential: "credential alias",
  text: "text",
};

const HINTS: Partial<Record<ParameterKind, string>> = {
  endpoint: "A URL, such as https://pricing.kestrel.internal/api/prices",
  credential:
    "The name of the security artifact on the tenant that holds the credential, never the secret itself",
  flag: "true or false",
  number: "A whole number",
};

/** Where a stage's value comes from, in words. */
function SourceBadge({ cell }: { cell: ParameterCell }) {
  switch (cell.source) {
    case "manager":
      return <Badge tone="accent">Set here{cell.updatedByName ? ` by ${cell.updatedByName}` : ""}</Badge>;
    case "environment":
      return <Badge tone="neutral">From the tenant</Badge>;
    case "archive":
      return <Badge tone="outline">Archive default</Badge>;
    case "placeholder":
      return <Badge tone="warn">Placeholder</Badge>;
    default:
      return <Badge tone="outline">Not set</Badge>;
  }
}

/**
 * One iFlow (P11): its review for a stage, the parameter manager, drift between stages, its adapters
 * with what each resolves to per stage, and what its change does to the version the stage runs.
 */
export function IflowView({ initial, canEdit }: { initial: IflowDetail; canEdit: boolean }) {
  const client = useQueryClient();
  const id = initial.artifact.id;
  const [target, setTarget] = useQueryState("target", parseAsString.withOptions({ history: "replace" }));
  const sid = target?.toUpperCase() || initial.target;
  const { data, isPending, isError, error, refetch } = useIflow(
    id,
    sid,
    sid === initial.target ? initial : undefined,
  );
  const [said, setSaid] = useState<string>();
  const selectId = useId();

  if (isPending) return <SkeletonLines lines={8} label="Reading the iFlow" />;
  if (isError) return <ErrorState message={error.message} onRetry={() => void refetch()} />;

  const save = async (system: string, key: string, value: string | null) => {
    const next = await api<IflowDetail>(
      `/integration/iflows/${encodeURIComponent(id)}/parameters?target=${encodeURIComponent(data.target)}`,
      { method: "PUT", body: { system, key, value } },
    );
    client.setQueryData(keys.iflow(id, data.target), next);
    invalidateIntegration(client);
    const review = next.review;
    setSaid(
      `${key} for ${system} ${value === null ? "now comes from the tenant" : "is saved"}.${
        review
          ? ` The review for ${review.target}: ${review.decision === "PASS" ? "pass" : review.decision === "WARN" ? "warn" : "block"}.`
          : ""
      }`,
    );
  };

  const q = `?target=${encodeURIComponent(data.target)}`;
  const findings = data.review?.findings ?? [];
  const versionOf = (v: number) => data.artifact.versions.find((x) => x.v === v)?.version ?? `v${v}`;
  const systems = data.adapters[0]?.endpoints.length ?? 0;
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <header className="flex flex-col gap-2">
        <nav aria-label="Breadcrumb" className="text-sm text-ink-subtle">
          <Link href={`/app/integration${q}`} className="hover:text-ink">
            Integration
          </Link>{" "}
          / <span className="text-ink-muted">{id}</span>
        </nav>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">{data.name}</h1>
            <p className="text-sm text-ink-muted">
              <span className="font-mono">IFLW:{id}</span>
              {data.artifact.package ? (
                <>
                  {" "}
                  in package <span className="font-mono">{data.artifact.package}</span>
                </>
              ) : null}{" "}
              · version {data.version}
              {data.change ? (
                <>
                  {" "}
                  · shipped by{" "}
                  <Link
                    href={`/app/changes/${encodeURIComponent(data.change.id)}${q}`}
                    className="font-mono text-accent-text hover:underline"
                  >
                    {data.change.id}
                  </Link>
                  {data.change.ticket ? ` for ${data.change.ticket}` : ""}
                </>
              ) : null}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={selectId} className="text-xs font-medium text-ink-muted">
              Stage
            </label>
            <Select
              id={selectId}
              className="w-auto"
              value={data.target}
              onChange={(e) => void setTarget(e.target.value)}
            >
              {data.parameters[0]?.cells.length
                ? data.parameters[0].cells.map((c) => (
                    <option key={c.system} value={c.system}>
                      {c.system} · {c.role}
                    </option>
                  ))
                : data.artifact.stages.map((s) => (
                    <option key={s.system} value={s.system}>
                      {s.system} · {s.role}
                    </option>
                  ))}
            </Select>
          </div>
        </div>
      </header>

      <Panel
        id="iflow-review"
        title={`Review for ${data.target}`}
        actions={data.review ? <StatusPill decision={data.review.decision} /> : undefined}
      >
        {!data.review ? (
          <EmptyState
            icon={<ShieldCheck aria-hidden="true" className="size-4" />}
            title="No change ships this iFlow"
          >
            Each stage runs the version it has; there is nothing to review.
          </EmptyState>
        ) : findings.length === 0 ? (
          <p className="text-sm text-ink-muted">
            No CPI rule fires for {data.target} with these values: the iFlow&apos;s package can go to{" "}
            {data.target}.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {findings.map((f) => (
              <li
                key={`${f.rule ?? f.check}-${f.ref ?? ""}-${f.line ?? ""}`}
                className="flex flex-col gap-1 rounded-md border border-border px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={severityTone(f.severity)}>{f.severity}</Badge>
                  <span className="font-mono text-xs">{f.rule ?? f.check}</span>
                  {f.ref ? (
                    <span className="font-mono text-xs text-ink-subtle">
                      {f.ref}
                      {f.line ? `, line ${f.line}` : ""}
                    </span>
                  ) : null}
                </div>
                <p>{f.message}</p>
                {f.excerpt ? (
                  <pre className="overflow-x-auto rounded-sm bg-surface-muted px-2 py-1 font-mono text-xs">
                    {f.excerpt}
                  </pre>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel id="parameters" title="Parameters">
        <div className="flex flex-col gap-3">
          <p className="max-w-3xl text-sm text-ink-muted">
            Each externalized parameter&apos;s value in each stage. A value set here is what every review and
            deploy of the package uses for that stage, and the change is in the audit log;{" "}
            <span className="whitespace-nowrap">clearing it</span> goes back to what the stage&apos;s tenant
            holds.
            {canEdit ? "" : " Your role can read the values but not change them."}
          </p>
          <p role="status" className="text-sm text-ink" aria-live="polite">
            {said}
          </p>
          {data.parameters.length === 0 ? (
            <p className="text-sm text-ink-subtle">The iFlow externalizes no parameters.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">
                  Each parameter&apos;s value per stage, and where it comes from
                </caption>
                <thead>
                  <tr className="text-left text-xs text-ink-subtle">
                    <th scope="col" className="py-1.5 pr-4 font-semibold">
                      Parameter
                    </th>
                    {data.parameters[0]?.cells.map((c) => (
                      <th key={c.system} scope="col" className="py-1.5 pr-4 font-semibold">
                        <span className="font-mono">{c.system}</span> · {c.role}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.parameters.map((p) => (
                    <tr key={p.name} className="border-t border-border align-top">
                      <th scope="row" className="py-2 pr-4 text-left font-normal">
                        <span className="font-mono text-xs font-medium">{p.name}</span>
                        <span className="block text-xs text-ink-subtle">
                          {KIND_WORDS[p.kind]} · used in {p.usedIn.join(", ") || "no property"}
                        </span>
                      </th>
                      {p.cells.map((c) => (
                        <td key={c.system} className="min-w-36 py-2 pr-4">
                          <ValueCell
                            name={p.name}
                            kind={p.kind}
                            cell={c}
                            canEdit={canEdit}
                            onSave={(value) => save(c.system, p.name, value)}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel id="drift" title="Drift between stages">
          {data.drift.length === 0 ? (
            <EmptyState
              icon={<ArrowLeftRight aria-hidden="true" className="size-4" />}
              title="The stages agree"
            >
              Every stage sets the same parameters, and no production value is a test stage&apos;s.
            </EmptyState>
          ) : (
            <ul className="flex flex-col gap-2 text-sm">
              {data.drift.map((d) => (
                <li key={`${d.environment}-${d.name}-${d.kind}`} className="flex flex-col gap-0.5">
                  <span>
                    <span className="font-mono text-xs">{d.environment}</span>{" "}
                    <span className="font-mono text-xs font-medium">{d.name}</span>
                  </span>
                  <span className="text-ink-muted">{d.message}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel id="iflow-diff" title="What the change does">
          {!data.diff ? (
            <p className="text-sm text-ink-subtle">No change ships a new version of this iFlow.</p>
          ) : data.diff.changes.length === 0 ? (
            <p className="text-sm text-ink-muted">
              Against {versionOf(data.diff.from)} in {data.diff.system}, {versionOf(data.diff.to)} changes no
              adapter, step, script, mapping or setting: only its version.
            </p>
          ) : (
            <div className="flex flex-col gap-2 text-sm">
              <p className="text-ink-muted">
                Against {versionOf(data.diff.from)} in {data.diff.system}, {versionOf(data.diff.to)} makes{" "}
                {data.diff.changes.length} changes.
              </p>
              <ul className="flex flex-col gap-1">
                {data.diff.changes.map((c) => (
                  <li
                    key={`${String(c.kind)}-${String(c.ref)}-${String(c.change)}-${String(c.message)}`}
                    className="flex flex-wrap gap-x-2"
                  >
                    <Badge
                      tone={c.change === "removed" ? "block" : c.change === "added" ? "pass" : "neutral"}
                    >
                      {String(c.change)}
                    </Badge>
                    <span>{String(c.message)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      </div>

      <Panel id="adapters" title="Adapters">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">
              Each adapter, its address as modeled, and what it resolves to per stage
            </caption>
            <thead>
              <tr className="text-left text-xs text-ink-subtle">
                <th scope="col" className="py-1.5 pr-4 font-semibold">
                  Adapter
                </th>
                <th scope="col" className="py-1.5 pr-4 font-semibold">
                  Address as modeled
                </th>
                {data.adapters[0]?.endpoints.map((e) => (
                  <th key={e.system} scope="col" className="py-1.5 pr-4 font-mono font-semibold">
                    {e.system}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.adapters.map((a) => (
                <tr key={a.id} className="border-t border-border align-top">
                  <th scope="row" className="py-2 pr-4 text-left font-normal">
                    <span className="font-medium">
                      {a.type} {a.direction}
                    </span>
                    <span className="block font-mono text-xs text-ink-subtle">
                      {a.id} · {a.participant}
                    </span>
                  </th>
                  <td className="min-w-36 py-2 pr-4 font-mono text-xs break-all">{a.address ?? "none"}</td>
                  {a.direction === "sender" ? (
                    <td colSpan={systems} className="py-2 pr-4 text-xs text-ink-muted">
                      Inbound: senders call it at this path on each stage&apos;s tenant.
                    </td>
                  ) : (
                    a.endpoints.map((e) => (
                      <td key={e.system} className="py-2 pr-4 font-mono text-xs break-all">
                        {e.value ?? <span className="text-ink-subtle">unresolved</span>}
                      </td>
                    ))
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-ink-subtle">
          {data.steps} steps
          {data.scripts.length ? ` · scripts ${data.scripts.join(", ")}` : ""}
          {data.mappings.length ? ` · mappings ${data.mappings.join(", ")}` : ""}
        </p>
      </Panel>
    </div>
  );
}

/** A stage's value, and when the role may, a form to set it or go back to the tenant's. */
function ValueCell({
  name,
  kind,
  cell,
  canEdit,
  onSave,
}: {
  name: string;
  kind: ParameterKind;
  cell: ParameterCell;
  canEdit: boolean;
  onSave: (value: string | null) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(cell.value ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const inputId = useId();
  const hintId = useId();
  const label = `${name} for ${cell.system}`;

  const run = async (v: string | null) => {
    setBusy(true);
    setError(undefined);
    try {
      await onSave(v);
      setEditing(false);
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : "The value wasn't saved.");
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(value.trim());
  };

  if (editing)
    return (
      <form onSubmit={submit} className="flex flex-col gap-1.5" aria-label={`Set ${label}`}>
        <label htmlFor={inputId} className="sr-only">
          {label}
        </label>
        {kind === "flag" ? (
          <Select
            id={inputId}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-describedby={hintId}
          >
            {value !== "true" && value !== "false" ? (
              <option value={value}>{value || "choose"}</option>
            ) : null}
            <option value="true">true</option>
            <option value="false">false</option>
          </Select>
        ) : (
          <Input
            id={inputId}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-describedby={hintId}
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-xs"
          />
        )}
        <span id={hintId} className="text-xs text-ink-subtle">
          {HINTS[kind] ?? `A ${KIND_WORDS[kind]}`}
        </span>
        {error ? (
          <p role="alert" className="text-xs text-block">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" type="submit" disabled={busy || value.trim() === ""}>
            {busy ? "Saving…" : "Save"}
          </Button>
          {cell.source === "manager" ? (
            <Button
              size="sm"
              variant="secondary"
              type="button"
              disabled={busy}
              onClick={() => void run(null)}
            >
              Use the tenant&apos;s
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            type="button"
            disabled={busy}
            onClick={() => {
              setEditing(false);
              setError(undefined);
              setValue(cell.value ?? "");
            }}
          >
            Cancel
          </Button>
        </div>
      </form>
    );

  return (
    <div className="flex flex-col gap-1">
      <span className="font-mono text-xs break-all">
        {cell.value ?? <span className="font-sans text-ink-subtle">no value</span>}
      </span>
      <span className="flex flex-wrap items-center gap-1.5">
        <SourceBadge cell={cell} />
        {canEdit ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5"
            aria-label={`Edit ${label}`}
            onClick={() => {
              setValue(cell.value ?? "");
              setEditing(true);
            }}
          >
            <Pencil aria-hidden="true" className="size-3.5" />
            Edit
          </Button>
        ) : null}
      </span>
      {cell.issue ? <span className="text-xs text-block">{cell.issue.message}</span> : null}
    </div>
  );
}
