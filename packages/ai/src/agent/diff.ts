/**
 * Line diff between the target's version of an object and the version the change ships, with the
 * new side's line numbers (the ones citations use) and hints for the risks only a reviewer reading
 * the code can judge (plan P4): changed pricing or tax constants, weakened authorization checks and
 * hard-coded organizational units. A hint is a pointer for the model, never a finding by itself.
 */

export interface DiffLine {
  op: " " | "+" | "-";
  oldLine?: number | undefined;
  newLine?: number | undefined;
  text: string;
  hints?: Hint[] | undefined;
}

export type Hint = "constant" | "authority" | "org_unit";

/** Longest-common-subsequence diff after trimming the common head and tail. */
export function lineDiff(a: readonly string[], b: readonly string[], maxCells = 4_000_000): DiffLine[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const out: DiffLine[] = [];
  for (let i = 0; i < head; i++) out.push({ op: " ", oldLine: i + 1, newLine: i + 1, text: a[i] as string });
  const am = a.slice(head, a.length - tail);
  const bm = b.slice(head, b.length - tail);
  const n = am.length;
  const m = bm.length;
  if (n * m > maxCells) {
    // Too large to align: show the middle as replaced.
    am.forEach((t, i) => {
      out.push({ op: "-", oldLine: head + i + 1, text: t });
    });
    bm.forEach((t, j) => {
      out.push({ op: "+", newLine: head + j + 1, text: t });
    });
  } else {
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        lcs[i * w + j] =
          am[i] === bm[j]
            ? (lcs[(i + 1) * w + j + 1] as number) + 1
            : Math.max(lcs[(i + 1) * w + j] as number, lcs[i * w + j + 1] as number);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) {
        out.push({ op: " ", oldLine: head + i + 1, newLine: head + j + 1, text: am[i] as string });
        i++;
        j++;
      } else if (j < m && (i >= n || (lcs[i * w + j + 1] as number) >= (lcs[(i + 1) * w + j] as number))) {
        out.push({ op: "+", newLine: head + j + 1, text: bm[j] as string });
        j++;
      } else {
        out.push({ op: "-", oldLine: head + i + 1, text: am[i] as string });
        i++;
      }
    }
  }
  for (let k = tail; k > 0; k--)
    out.push({
      op: " ",
      oldLine: a.length - k + 1,
      newLine: b.length - k + 1,
      text: a[a.length - k] as string,
    });
  for (const d of out) if (d.op !== " ") d.hints = hintsFor(d.op, d.text);
  return out;
}

const MONEY_NAME =
  /(rate|price|pric|tax|vat|discount|disc|percent|pct|factor|surcharge|fee|amount|margin|rebate|commission)/i;
const ORG_FIELD =
  /\b\w*(bukrs|werks|vkorg|ekorg|vtweg|spart|lgort|kokrs|vstel|bwkey|gsber|prctr)\w*\s*(?:=|<>|\bEQ\b|\bNE\b)\s*'[^']+'/i;

function hintsFor(op: "+" | "-", text: string): Hint[] | undefined {
  const code = text.trimStart().startsWith("*") ? "" : text.replace(/".*$/, "");
  const hints: Hint[] = [];
  const isConstant =
    /\bCONSTANTS\b[^.]*\bVALUE\b/i.test(code) ||
    (MONEY_NAME.test(code) && /=\s*(?:'[\d.,]+'|[\d]+(?:\.\d+)?)\s*(?:[*/+-]|\.|$)/.test(code));
  if (isConstant) hints.push("constant");
  // A removed check, or one commented out in the new version.
  if (
    (op === "-" && /\bAUTHORITY-CHECK\b/i.test(code)) ||
    (op === "+" && /^\s*\*.*\bAUTHORITY-CHECK\b/i.test(text))
  )
    hints.push("authority");
  if (op === "-" && /\bsy-subrc\b/i.test(code) && /\bIF\b/i.test(code)) hints.push("authority");
  if (op === "+" && ORG_FIELD.test(code)) hints.push("org_unit");
  return hints.length > 0 ? [...new Set(hints)] : undefined;
}

/** Changed lines with `context` unchanged lines around them, as hunks. */
export function hunks(diff: readonly DiffLine[], context = 3): DiffLine[][] {
  const keep = new Set<number>();
  diff.forEach((d, i) => {
    if (d.op === " ") return;
    for (let k = Math.max(0, i - context); k <= Math.min(diff.length - 1, i + context); k++) keep.add(k);
  });
  const out: DiffLine[][] = [];
  let current: DiffLine[] = [];
  let last = -2;
  for (const i of [...keep].sort((x, y) => x - y)) {
    if (i !== last + 1 && current.length > 0) {
      out.push(current);
      current = [];
    }
    current.push(diff[i] as DiffLine);
    last = i;
  }
  if (current.length > 0) out.push(current);
  return out;
}

/** Diff lines as the agent reads them: new-side line numbers, `-` lines without one. */
export function renderHunks(hs: readonly DiffLine[][]): string {
  return hs
    .map((h) =>
      h
        .map((d) => {
          const num = d.newLine !== undefined ? String(d.newLine).padStart(5) : "     ";
          const hint = d.hints ? `   [hint: ${d.hints.join(", ")}]` : "";
          return `${d.op}${num}  ${d.text}${hint}`;
        })
        .join("\n"),
    )
    .join("\n  ...\n");
}
