/* biome-ignore-all lint/a11y/noRedundantRoles: explicit table roles keep the semantics Safari drops when a table's CSS display changes (the virtualized grid) */
"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Badge,
  Button,
  CleanCoreBadge,
  cn,
  EmptyState,
  ErrorState,
  Input,
  Select,
  SkeletonLines,
  StatusPill,
} from "@triage/ui";
import { Bookmark, Search, Trash2 } from "lucide-react";
import Link from "next/link";
import { debounce, parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { useChanges, useCleanCoreLevels } from "@/lib/queries";
import type { ChangeRow, CleanCoreLevel } from "@/lib/types";

const DECISIONS = ["all", "BLOCK", "WARN", "PASS", "human", "unreviewed"] as const;
const STAGES = ["all", "waiting", "imported"] as const;
const SORTS = ["newest", "oldest", "id"] as const;

const FILTERS = {
  q: parseAsString.withDefault("").withOptions({ limitUrlUpdates: debounce(250) }),
  decision: parseAsStringLiteral(DECISIONS).withDefault("all"),
  stage: parseAsStringLiteral(STAGES).withDefault("all"),
  target: parseAsString.withDefault(""),
  sort: parseAsStringLiteral(SORTS).withDefault("newest"),
};

interface View {
  name: string;
  query: string;
}

const BUILT_IN: View[] = [
  { name: "Blocked", query: "decision=BLOCK" },
  { name: "Needs a human", query: "decision=human" },
  { name: "Waiting for production", query: "stage=waiting" },
  { name: "Not reviewed yet", query: "decision=unreviewed&stage=waiting" },
];
const VIEWS_KEY = "triage-views";

function loadViews(): View[] {
  try {
    const v = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? "[]") as View[];
    return Array.isArray(v)
      ? v.filter((x) => typeof x?.name === "string" && typeof x?.query === "string")
      : [];
  } catch {
    return [];
  }
}

const COLS =
  "grid-cols-[9.5rem_minmax(0,1fr)_6rem] @3xl:grid-cols-[9.5rem_minmax(0,1fr)_8rem_6.5rem_5rem_6rem] @5xl:grid-cols-[9.5rem_minmax(0,1fr)_8rem_6.5rem_5rem_7rem_6rem]";
const ROW = 44;
/** Rows per read of their clean-core levels. */
const CHUNK = 50;

const day = (iso?: string) => (iso ? iso.slice(0, 10) : "");

/**
 * Changes (I.4 screen 4): every transport in the landscape, virtualized so thousands stay fast.
 * Filters live in the URL (shareable, back-button safe); views save a filter set in this browser.
 */
export function ChangesTable() {
  const [f, setF] = useQueryStates(FILTERS, { history: "replace" });
  const { data, isPending, isError, error, refetch } = useChanges(f.target || undefined);
  const [views, setViews] = useState<View[]>([]);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const searchId = useId();
  const viewId = useId();

  useEffect(() => setViews(loadViews()), []);

  // Sorting and lower-casing happen once per load and sort order, not on every key: filtering
  // 5,000 rows then stays a single pass over prepared strings.
  const sorted = useMemo(() => {
    if (!data) return [];
    const out = data.changes.map((c: ChangeRow) => ({
      c,
      text: `${c.id}\n${c.description}\n${c.author}`.toLowerCase(),
      inTarget: c.imported.includes(data.target),
    }));
    if (f.sort === "id") out.sort((a, b) => (a.c.id < b.c.id ? -1 : 1));
    else {
      const dir = f.sort === "oldest" ? 1 : -1;
      out.sort((a, b) =>
        (a.c.exportedAt ?? "") < (b.c.exportedAt ?? "")
          ? -dir
          : (a.c.exportedAt ?? "") > (b.c.exportedAt ?? "")
            ? dir
            : 0,
      );
    }
    return out;
  }, [data, f.sort]);

  // The box shows each key at once; the list follows at a lower priority, so typing never waits for
  // it (INP, plan I.1).
  const query = useDeferredValue(f.q.trim().toLowerCase());
  const rows = useMemo(
    () =>
      sorted
        .filter(({ c, text, inTarget }) => {
          if (query && !text.includes(query)) return false;
          const d = c.latest;
          if (f.decision === "unreviewed" && d) return false;
          if (f.decision === "human" && !d?.needsHuman) return false;
          if (
            (f.decision === "BLOCK" || f.decision === "WARN" || f.decision === "PASS") &&
            d?.decision !== f.decision
          )
            return false;
          if (f.stage === "waiting" && (inTarget || c.status !== "released")) return false;
          if (f.stage === "imported" && !inTarget) return false;
          return true;
        })
        .map(({ c }) => c),
    [sorted, query, f.decision, f.stage],
  );

  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    // Rows past the fold cost every restyle of the page: 12 a side made a theme switch about 40 ms
    // slower at 4x CPU (INP, plan I.1). j and k need only the next row to exist.
    overscan: 4,
  });

  // Clean-core levels for the rows on screen, a chunk of the list at a time.
  const items = virtual.getVirtualItems();
  const c0 = Math.floor((items[0]?.index ?? 0) / CHUNK);
  const c1 = Math.floor((items[items.length - 1]?.index ?? -1) / CHUNK);
  const chunks = useMemo(() => {
    const out: string[][] = [];
    for (let c = c0; c <= c1; c++) out.push(rows.slice(c * CHUNK, (c + 1) * CHUNK).map((r) => r.id));
    return out;
  }, [rows, c0, c1]);
  const core = useCleanCoreLevels(data?.target, chunks);

  const current = new URLSearchParams(
    Object.entries({ q: f.q, decision: f.decision, stage: f.stage, sort: f.sort })
      .filter(([k, v]) => v && v !== "all" && !(k === "sort" && v === "newest"))
      .map(([k, v]) => [k, String(v)]),
  ).toString();
  const applyView = (query: string) => {
    const p = new URLSearchParams(query);
    void setF({
      q: p.get("q") ?? "",
      decision: (p.get("decision") as (typeof DECISIONS)[number]) ?? "all",
      stage: (p.get("stage") as (typeof STAGES)[number]) ?? "all",
      sort: (p.get("sort") as (typeof SORTS)[number]) ?? "newest",
    });
  };
  const saveView = () => {
    const n = name.trim();
    if (!n) return;
    const next = [...views.filter((v) => v.name !== n), { name: n, query: current }];
    setViews(next);
    localStorage.setItem(VIEWS_KEY, JSON.stringify(next));
    setNaming(false);
    setName("");
  };
  const deleteView = (n: string) => {
    const next = views.filter((v) => v.name !== n);
    setViews(next);
    localStorage.setItem(VIEWS_KEY, JSON.stringify(next));
  };
  const activeView = [...BUILT_IN, ...views].find((v) => v.query === current)?.name ?? "";

  return (
    <div className="flex flex-col gap-4">
      <search className="flex flex-wrap items-end gap-3" aria-label="Filter changes">
        <div className="flex min-w-56 flex-1 flex-col gap-1">
          <label htmlFor={searchId} className="text-xs font-medium text-ink-muted">
            Search
          </label>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-subtle"
            />
            <ChangeSearch id={searchId} value={f.q} commit={(q) => void setF({ q })} />
          </div>
        </div>
        <Filter
          label="Decision"
          value={f.decision}
          onChange={(v) => void setF({ decision: v as (typeof DECISIONS)[number] })}
        >
          <option value="all">Any</option>
          <option value="BLOCK">Blocked</option>
          <option value="WARN">Warnings</option>
          <option value="PASS">Passed</option>
          <option value="human">Needs a human</option>
          <option value="unreviewed">Not reviewed</option>
        </Filter>
        <Filter
          label="Stage"
          value={f.stage}
          onChange={(v) => void setF({ stage: v as (typeof STAGES)[number] })}
        >
          <option value="all">Any</option>
          <option value="waiting">Waiting for {data?.target ?? "the target"}</option>
          <option value="imported">Imported into {data?.target ?? "the target"}</option>
        </Filter>
        <Filter
          label="Target"
          value={f.target || data?.target || ""}
          onChange={(v) => void setF({ target: v })}
        >
          {(data?.systems ?? []).map((s) => (
            <option key={s.sid} value={s.sid}>
              {s.sid} ({s.role})
            </option>
          ))}
        </Filter>
        <Filter
          label="Sort"
          value={f.sort}
          onChange={(v) => void setF({ sort: v as (typeof SORTS)[number] })}
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="id">By id</option>
        </Filter>
      </search>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor={viewId} className="flex items-center gap-1.5 text-ink-muted">
          <Bookmark aria-hidden="true" className="size-4" />
          View
        </label>
        <Select
          id={viewId}
          className="h-8 w-auto"
          value={activeView}
          onChange={(e) => {
            const v = [...BUILT_IN, ...views].find((x) => x.name === e.target.value);
            applyView(v?.query ?? "");
          }}
        >
          <option value="">{activeView ? "All changes" : current ? "Custom filter" : "All changes"}</option>
          <optgroup label="Built in">
            {BUILT_IN.map((v) => (
              <option key={v.name} value={v.name}>
                {v.name}
              </option>
            ))}
          </optgroup>
          {views.length > 0 ? (
            <optgroup label="Saved in this browser">
              {views.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name}
                </option>
              ))}
            </optgroup>
          ) : null}
        </Select>
        {naming ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              saveView();
            }}
          >
            <Input
              aria-label="Name of the view"
              autoFocus
              className="h-8 w-44"
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setNaming(false);
              }}
            />
            <Button size="sm" type="submit" disabled={!name.trim()}>
              Save
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setNaming(false)}>
              Cancel
            </Button>
          </form>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setNaming(true)} disabled={!current}>
            Save this view
          </Button>
        )}
        {views.some((v) => v.name === activeView) ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => deleteView(activeView)}
            aria-label={`Delete the view ${activeView}`}
          >
            <Trash2 aria-hidden="true" />
            Delete view
          </Button>
        ) : null}
        <span className="ml-auto text-ink-muted" aria-live="polite">
          {data ? `${rows.length.toLocaleString()} of ${data.changes.length.toLocaleString()} changes` : ""}
        </span>
      </div>

      <div className="@container rounded-md border border-border bg-surface shadow-sm">
        {isPending ? (
          <div className="p-5">
            <SkeletonLines lines={8} label="Loading changes" />
          </div>
        ) : isError ? (
          <div className="p-5">
            <ErrorState message={error.message} onRetry={() => void refetch()} />
          </div>
        ) : rows.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="No change matches"
              action={
                <Button size="sm" variant="secondary" onClick={() => applyView("")}>
                  Clear the filters
                </Button>
              }
            >
              {data.changes.length} changes in the landscape; none fits these filters.
            </EmptyState>
          </div>
        ) : (
          // TanStack Virtual's table pattern: real table elements laid out as a grid, rows positioned in a
          // scrolling box. The explicit roles keep the table semantics that Safari drops once a table's
          // CSS display changes.
          <div ref={scroller} className="h-[max(24rem,calc(100dvh-22rem))] overflow-y-auto">
            <table role="table" className="grid w-full" aria-rowcount={rows.length + 1}>
              <caption className="sr-only">Changes, reviewed against {data.target}</caption>
              <thead role="rowgroup" className="sticky top-0 z-10 grid border-b border-border bg-surface">
                <tr
                  role="row"
                  aria-rowindex={1}
                  className={cn("grid gap-3 px-4 py-2 text-left text-xs font-semibold text-ink-subtle", COLS)}
                >
                  <th role="columnheader" scope="col">
                    Change
                  </th>
                  <th role="columnheader" scope="col">
                    Description
                  </th>
                  <th role="columnheader" scope="col" className="hidden @3xl:block">
                    Author
                  </th>
                  <th role="columnheader" scope="col" className="hidden @3xl:block">
                    Exported
                  </th>
                  <th
                    role="columnheader"
                    scope="col"
                    className="hidden @3xl:block"
                    title="Risk is scored from phase P14. Clean core: the worst level the change ships to the target"
                  >
                    Risk · core
                  </th>
                  <th role="columnheader" scope="col" className="hidden @5xl:block">
                    In
                  </th>
                  <th role="columnheader" scope="col">
                    Decision
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup" className="relative grid" style={{ height: virtual.getTotalSize() }}>
                {virtual.getVirtualItems().map((v) => {
                  const c = rows[v.index] as ChangeRow;
                  return (
                    <tr
                      key={c.id}
                      role="row"
                      aria-rowindex={v.index + 2}
                      className={cn(
                        "absolute inset-x-0 grid items-center gap-3 border-b border-border px-4 text-sm hover:bg-surface-muted",
                        COLS,
                      )}
                      style={{ height: ROW, transform: `translateY(${v.start}px)` }}
                    >
                      <td role="cell" className="flex items-center gap-1.5">
                        <Link
                          data-nav-item
                          href={`/app/changes/${c.id}?target=${data.target}`}
                          className="rounded-sm font-mono text-xs text-accent-text hover:underline"
                        >
                          {c.id}
                        </Link>
                        {c.urgent ? <Badge tone="warn">Urgent</Badge> : null}
                      </td>
                      <td role="cell" className="truncate" title={c.description}>
                        {c.description}
                        <span className="ml-2 text-xs text-ink-subtle">
                          {c.objects} object{c.objects === 1 ? "" : "s"}
                        </span>
                      </td>
                      <td role="cell" className="hidden truncate text-ink-muted @3xl:block">
                        {c.author}
                      </td>
                      <td role="cell" className="hidden font-mono text-xs text-ink-muted @3xl:block">
                        {day(c.exportedAt)}
                      </td>
                      <td role="cell" className="hidden items-center gap-1 text-xs text-ink-subtle @3xl:flex">
                        <span aria-hidden="true">– ·</span>
                        <span className="sr-only">Risk not scored.</span>
                        <CoreCell level={core.levels.get(c.id)} unavailable={core.unavailable} />
                      </td>
                      <td role="cell" className="hidden truncate font-mono text-xs text-ink-muted @5xl:block">
                        {c.imported.length ? c.imported.join(" ") : "–"}
                      </td>
                      <td role="cell">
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
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data ? <p className="text-xs text-ink-subtle">Data: {data.about}.</p> : null}
    </div>
  );
}

/** The change's clean-core level: rated, using no SAP object, or still being read. */
function CoreCell({ level, unavailable }: { level: ChangeLevel; unavailable: boolean }) {
  if (unavailable) return <CleanCoreBadge compact note="the Cloudification Repository isn't loaded" />;
  if (level === undefined)
    return (
      <span className="text-ink-subtle">
        <span aria-hidden="true">…</span>
        <span className="sr-only">Clean core being rated</span>
      </span>
    );
  return <CleanCoreBadge compact level={level} note="it uses no SAP object" />;
}

type ChangeLevel = CleanCoreLevel | null | undefined;

/** Keep keystrokes local. Batch URL changes, virtualizer updates and clean-core requests
 * during a burst, and commit immediately when leaving the field or pressing Enter. */
function ChangeSearch({ id, value, commit }: { id: string; value: string; commit: (q: string) => void }) {
  const [draft, setDraft] = useState(value);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setDraft(value);
    return () => clearTimeout(pending.current);
  }, [value]);
  const flush = (q: string) => {
    clearTimeout(pending.current);
    if (q !== value) commit(q);
  };
  return (
    <Input
      id={id}
      data-search
      type="search"
      placeholder="Id, description or author"
      className="pl-8"
      value={draft}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        clearTimeout(pending.current);
        if (!next) flush(next);
        else pending.current = setTimeout(() => flush(next), 180);
      }}
      onBlur={(e) => flush(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") flush(e.currentTarget.value);
      }}
    />
  );
}

function Filter({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-ink-muted">
        {label}
      </label>
      <Select id={id} className="w-auto" value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </Select>
    </div>
  );
}
