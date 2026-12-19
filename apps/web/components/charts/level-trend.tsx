"use client";

import { Button, CLEAN_CORE_WORDS } from "@triage/ui";
import { BarChart3, Table2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { resolvedTheme } from "@/lib/theme";
import type { CleanCoreLevel, TrendPoint } from "@/lib/types";

/**
 * Objects at each clean-core level, month by month (dataviz: four ordered levels stacked, one hue
 * each, the same as the level badges; adjacent pairs validated for colour vision in both modes with
 * scripts/validate_palette.js; a 1 px surface edge between segments; legend in words above; a
 * tooltip per month; a table twin). ECharts loads only when the chart scrolls into view.
 */
const LEVELS: CleanCoreLevel[] = ["A", "B", "C", "D"];
const INK = {
  light: {
    level: { A: "#15803d", B: "#4338ca", C: "#d97706", D: "#b91c1c" },
    axis: "#63636e",
    grid: "#e1e1e7",
    surface: "#ffffff",
    tip: "#ffffff",
    text: "#16161d",
  },
  dark: {
    level: { A: "#16a34a", B: "#818cf8", C: "#d68a0b", D: "#dc2626" },
    axis: "#93939f",
    grid: "#2a2a34",
    surface: "#15151b",
    tip: "#15151b",
    text: "#ececf1",
  },
};

type Chart = { setOption: (o: unknown, notMerge?: boolean) => void; resize: () => void; dispose: () => void };

const monthLabel = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

export function LevelTrend({ points, system }: { points: TrendPoint[]; system: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [table, setTable] = useState(false);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const sync = () => setDark(resolvedTheme() === "dark");
    sync();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", sync);
    window.addEventListener("triage-theme", sync);
    return () => {
      media.removeEventListener("change", sync);
      window.removeEventListener("triage-theme", sync);
    };
  }, []);

  useEffect(() => {
    if (table || visible || !box.current) return;
    const io = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting)) {
        setVisible(true);
        io.disconnect();
      }
    });
    io.observe(box.current);
    return () => io.disconnect();
  }, [table, visible]);

  useEffect(() => {
    if (!visible || table || !box.current) return;
    let live = true;
    let cleanup = () => {};
    (async () => {
      const [core, charts, components, renderers] = await Promise.all([
        import("echarts/core"),
        import("echarts/charts"),
        import("echarts/components"),
        import("echarts/renderers"),
      ]);
      core.use([
        charts.BarChart,
        components.GridComponent,
        components.TooltipComponent,
        components.AriaComponent,
        renderers.SVGRenderer,
      ]);
      if (!live || !box.current) return;
      const c = core.init(box.current, undefined, { renderer: "svg" }) as unknown as Chart;
      const ink = INK[dark ? "dark" : "light"];
      c.setOption(
        {
          animation: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          aria: {
            enabled: true,
            label: { description: `Objects at each clean-core level in ${system}, by month` },
          },
          grid: { left: 40, right: 8, top: 12, bottom: 24 },
          xAxis: {
            type: "category",
            data: points.map((p) => monthLabel(p.month)),
            axisTick: { show: false },
            axisLine: { lineStyle: { color: ink.grid } },
            axisLabel: { color: ink.axis, fontSize: 11, hideOverlap: true },
          },
          yAxis: {
            type: "value",
            minInterval: 1,
            splitNumber: 3,
            axisLabel: { color: ink.axis, fontSize: 11 },
            splitLine: { lineStyle: { color: ink.grid, width: 1, type: "solid" } },
          },
          tooltip: {
            trigger: "axis",
            axisPointer: { type: "shadow" },
            backgroundColor: ink.tip,
            borderColor: ink.grid,
            textStyle: { color: ink.text, fontSize: 12 },
            formatter: (ps: Array<{ dataIndex: number }>) => {
              const p = points[ps[0]?.dataIndex ?? -1];
              if (!p) return "";
              const d = document.createElement("div");
              const strong = document.createElement("strong");
              strong.textContent = monthLabel(p.month);
              d.append(strong);
              for (const l of [...LEVELS].reverse()) {
                d.append(document.createElement("br"), `Level ${l}: ${p.counts[l]}`);
              }
              d.append(
                document.createElement("br"),
                `${p.none} using no SAP object · ${p.imports} import${p.imports === 1 ? "" : "s"}`,
              );
              return d;
            },
          },
          series: LEVELS.map((l) => ({
            name: `Level ${l}`,
            type: "bar",
            stack: "levels",
            barMaxWidth: 24,
            data: points.map((p) => p.counts[l]),
            itemStyle: { color: ink.level[l], borderColor: ink.surface, borderWidth: 1 },
            emphasis: { focus: "none", itemStyle: { opacity: 0.85 } },
          })),
        },
        true,
      );
      const onResize = () => c.resize();
      window.addEventListener("resize", onResize);
      cleanup = () => {
        window.removeEventListener("resize", onResize);
        c.dispose();
      };
    })().catch(() => {
      if (live) setFailed(true);
    });
    return () => {
      live = false;
      cleanup();
    };
  }, [visible, table, points, system, dark]);

  const last = points[points.length - 1];
  const ink = INK[dark ? "dark" : "light"];
  return (
    <figure className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <figcaption className="text-sm font-medium">Objects at each level, by month</figcaption>
        <Button variant="ghost" size="sm" onClick={() => setTable((t) => !t)} aria-pressed={table}>
          {table ? <BarChart3 aria-hidden="true" /> : <Table2 aria-hidden="true" />}
          {table ? "Chart" : "Table"}
        </Button>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
        {LEVELS.map((l) => (
          <li key={l} className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2.5 rounded-sm" style={{ background: ink.level[l] }} />
            Level {l}: {CLEAN_CORE_WORDS[l]}
          </li>
        ))}
      </ul>
      {table || failed ? (
        <div className="max-h-64 overflow-y-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Objects at each clean-core level in {system}, by month</caption>
            <thead>
              <tr className="text-left text-xs text-ink-subtle">
                <th scope="col" className="py-1 font-semibold">
                  Month
                </th>
                {LEVELS.map((l) => (
                  <th key={l} scope="col" className="py-1 text-right font-semibold">
                    {l}
                  </th>
                ))}
                <th scope="col" className="py-1 text-right font-semibold">
                  No SAP use
                </th>
                <th scope="col" className="py-1 text-right font-semibold">
                  Imports
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {points.map((p) => (
                <tr key={p.month} className="border-t border-border">
                  <td className="py-1">{monthLabel(p.month)}</td>
                  {LEVELS.map((l) => (
                    <td key={l} className="py-1 text-right">
                      {p.counts[l]}
                    </td>
                  ))}
                  <td className="py-1 text-right">{p.none}</td>
                  <td className="py-1 text-right">{p.imports}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={box}
          className="h-56 w-full"
          role="img"
          aria-label={
            last
              ? `Objects at each clean-core level in ${system} over ${points.length} months. In ${monthLabel(last.month)}: ${LEVELS.map((l) => `${last.counts[l]} at Level ${l}`).join(", ")}. The table view lists every month.`
              : `No months to show for ${system}.`
          }
        />
      )}
    </figure>
  );
}
