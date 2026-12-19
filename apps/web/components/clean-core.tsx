"use client";

import { cn } from "@triage/ui";
import type { CleanCoreUse } from "@/lib/types";

/** One use in words: "BSEG (table): Level C, an internal SAP object…, line 7; use I_OPERATIONALACCTGDOCITEM". */
export function UseLine({ use: u }: { use: CleanCoreUse }) {
  return (
    <>
      <span className="font-mono">{u.name}</span>
      <span className="text-ink-subtle">
        {" "}
        ({u.kind}
        {u.write ? ", written" : ""})
      </span>
      : Level {u.level}, {u.why}
      {u.line ? <span className="text-ink-subtle">, line {u.line}</span> : null}
      {u.successors.length ? (
        <>
          ; use{" "}
          {u.successors.map((k, i) => {
            const level = u.successorLevels.find((s) => s.key === k)?.level;
            return (
              <span key={k}>
                {i ? ", " : ""}
                <span className="font-mono">{k.split(":")[1] ?? k}</span>
                {level ? <span className="text-ink-subtle"> (Level {level})</span> : null}
              </span>
            );
          })}
        </>
      ) : u.successorConcept ? (
        <>; {u.successorConcept}</>
      ) : null}
    </>
  );
}

type Op = { kind: "same" | "del" | "add"; text: string; a?: number; b?: number };

/** The lines that differ, by longest common subsequence (sources here are a few hundred lines). */
export function lineOps(before: string, after: string): Op[] {
  const a = before.split("\n");
  const b = after.split("\n");
  // Trim the common head and tail first: a patch touches a few lines of a long file.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const am = a.slice(head, a.length - tail);
  const bm = b.slice(head, b.length - tail);
  const n = am.length;
  const m = bm.length;
  const ops: Op[] = a.slice(0, head).map((text, i) => ({ kind: "same", text, a: i + 1, b: i + 1 }));
  const rest = () => {
    for (let k = 0; k < tail; k++) {
      const ai = a.length - tail + k;
      const bi = b.length - tail + k;
      ops.push({ kind: "same", text: a[ai] as string, a: ai + 1, b: bi + 1 });
    }
    return ops;
  };
  // A rewrite too big to align line by line reads as the old lines, then the new.
  if (n * m > 4_000_000) {
    for (const [k, text] of am.entries()) ops.push({ kind: "del", text, a: head + k + 1 });
    for (const [k, text] of bm.entries()) ops.push({ kind: "add", text, b: head + k + 1 });
    return rest();
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      (dp[i] as Uint16Array)[j] =
        am[i] === bm[j]
          ? ((dp[i + 1] as Uint16Array)[j + 1] as number) + 1
          : Math.max((dp[i + 1] as Uint16Array)[j] as number, (dp[i] as Uint16Array)[j + 1] as number);
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && am[i] === bm[j]) {
      ops.push({ kind: "same", text: am[i] as string, a: head + i + 1, b: head + j + 1 });
      i++;
      j++;
    } else if (
      i < n &&
      (j === m || ((dp[i + 1] as Uint16Array)[j] as number) >= ((dp[i] as Uint16Array)[j + 1] as number))
    ) {
      // Removed lines before added ones, as diffs read.
      ops.push({ kind: "del", text: am[i] as string, a: head + i + 1 });
      i++;
    } else {
      ops.push({ kind: "add", text: bm[j] as string, b: head + j + 1 });
      j++;
    }
  }
  return rest();
}

/** A patch as removed and added lines, with two lines of context around each change. */
export function PatchDiff({ before, after, file }: { before: string; after: string; file: string }) {
  const ops = lineOps(before, after);
  const near = new Set<number>();
  ops.forEach((o, k) => {
    if (o.kind !== "same") for (let d = -2; d <= 2; d++) near.add(k + d);
  });
  const rows: Array<Op | "gap"> = [];
  ops.forEach((o, k) => {
    if (near.has(k)) rows.push(o);
    else if (rows[rows.length - 1] !== "gap") rows.push("gap");
  });
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full font-mono text-xs">
        <caption className="sr-only">The patch to {file}: lines removed and added</caption>
        <thead className="sr-only">
          <tr>
            <th scope="col">Line before</th>
            <th scope="col">Line after</th>
            <th scope="col">Change</th>
            <th scope="col">Code</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, k) =>
            r === "gap" ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: gaps have no identity of their own.
              <tr key={`gap-${k}`} className="bg-surface-muted text-ink-subtle">
                <td colSpan={4} className="px-2 py-0.5">
                  ⋯
                </td>
              </tr>
            ) : (
              <tr
                // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one diff never reorder.
                key={k}
                className={cn(r.kind === "del" && "bg-block-soft", r.kind === "add" && "bg-pass-soft")}
              >
                <td className="w-10 px-2 text-right text-ink-subtle select-none">{r.a ?? ""}</td>
                <td className="w-10 px-2 text-right text-ink-subtle select-none">{r.b ?? ""}</td>
                <td className="w-4 select-none">
                  <span aria-hidden="true">{r.kind === "del" ? "−" : r.kind === "add" ? "+" : " "}</span>
                  <span className="sr-only">
                    {r.kind === "del" ? "removed" : r.kind === "add" ? "added" : ""}
                  </span>
                </td>
                <td className="px-2 whitespace-pre">{r.text}</td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}
