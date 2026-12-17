import { EmptyState } from "@triage/ui";
import type { Dashboard } from "@/lib/types";

/**
 * Findings by system and check, as a heatmap that is also the table (dataviz: magnitude in a grid →
 * one sequential hue; the counts are the cell text, so nothing depends on colour). Bins and inks come
 * from the validated blue ramp: light 150/300/550/650, dark flipped 650/550/400/200, each with a text
 * colour that clears 4.5:1 inside it.
 */
const BINS = [
  { min: 1, max: 1, label: "1", cls: "tr-heat-1" },
  { min: 2, max: 3, label: "2–3", cls: "tr-heat-2" },
  { min: 4, max: 7, label: "4–7", cls: "tr-heat-3" },
  { min: 8, max: Number.POSITIVE_INFINITY, label: "8+", cls: "tr-heat-4" },
];
const bin = (n: number) => BINS.find((b) => n >= b.min && n <= b.max);
const pretty = (check: string) => check.replaceAll("_", " ");

export function HeatmapTable({ heatmap, days }: { heatmap: Dashboard["heatmap"]; days: number }) {
  if (heatmap.cells.length === 0)
    return (
      <EmptyState title="No findings in this period">
        Reviews into {heatmap.systems.join(" or ")} in the last {days} days found nothing above INFO, or none
        ran.
      </EmptyState>
    );
  const at = new Map(heatmap.cells.map((c) => [`${c.system}|${c.check}`, c]));
  const checks = heatmap.checks.filter((k) => heatmap.cells.some((c) => c.check === k));
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0.5 text-sm">
          <caption className="sr-only">
            Findings above INFO per check and target system, from reviews in the last {days} days
          </caption>
          <thead>
            <tr>
              <th scope="col" className="px-2 py-1 text-left text-xs font-semibold text-ink-subtle">
                Check
              </th>
              {heatmap.systems.map((s) => (
                <th
                  key={s}
                  scope="col"
                  className="w-20 px-2 py-1 text-center font-mono text-xs font-semibold text-ink-subtle"
                >
                  {s}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {checks.map((k) => (
              <tr key={k}>
                <th scope="row" className="px-2 py-1 text-left text-xs font-normal text-ink-muted">
                  {pretty(k)}
                </th>
                {heatmap.systems.map((s) => {
                  const c = at.get(`${s}|${k}`);
                  const b = c ? bin(c.findings) : undefined;
                  const detail = c
                    ? `${c.findings} finding${c.findings === 1 ? "" : "s"} in ${c.reviews} review${c.reviews === 1 ? "" : "s"}${c.block ? `, ${c.block} blocking` : ""}`
                    : "no findings";
                  return (
                    <td
                      key={s}
                      title={`${s} · ${pretty(k)}: ${detail}`}
                      className={`h-8 rounded-sm text-center font-mono text-xs tabular-nums ${b ? b.cls : "bg-surface-muted text-ink-subtle"}`}
                    >
                      <span aria-hidden="true">{c ? c.findings : "·"}</span>
                      <span className="sr-only">{detail}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted" aria-hidden="true">
        <span>Findings</span>
        <span className="flex items-center gap-1">
          <span className="inline-block size-3 rounded-sm bg-surface-muted" />0
        </span>
        {BINS.map((b) => (
          <span key={b.label} className="flex items-center gap-1">
            <span className={`inline-block size-3 rounded-sm ${b.cls}`} />
            {b.label}
          </span>
        ))}
      </div>
      {checks.length < heatmap.checks.length ? (
        <p className="text-xs text-ink-subtle">
          {heatmap.checks.length - checks.length} of {heatmap.checks.length} checks found nothing and are not
          listed.
        </p>
      ) : null}
    </div>
  );
}
