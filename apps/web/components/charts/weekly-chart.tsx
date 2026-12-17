"use client";

import { Button } from "@triage/ui";
import { BarChart3, Table2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { resolvedTheme } from "@/lib/theme";
import type { Delivery } from "@/lib/types";

/**
 * Deployments per week into the target (dataviz: one series → one hue, no legend, the title names it;
 * thin bars with a 4 px rounded data end; hairline grid; a tooltip per bar; a table twin). ECharts
 * loads only when the chart scrolls into view, so it costs nothing to a page that never shows it.
 */
const INK = {
  light: { bar: "#257de0", axis: "#63636e", grid: "#e1e1e7", tip: "#ffffff", text: "#16161d" },
  dark: { bar: "#338ced", axis: "#93939f", grid: "#2a2a34", tip: "#15151b", text: "#ececf1" },
};

type Chart = { setOption: (o: unknown, notMerge?: boolean) => void; resize: () => void; dispose: () => void };

const label = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" });

export function WeeklyChart({ weekly, target }: { weekly: Delivery["weekly"]; target: string }) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<Chart>(undefined);
  const [table, setTable] = useState(false);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);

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
      chart.current = c;
      const paint = () => {
        const ink = INK[resolvedTheme()];
        c.setOption(
          {
            animation: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
            aria: { enabled: true, label: { description: `Deployments per week into ${target}` } },
            grid: { left: 32, right: 8, top: 12, bottom: 24 },
            xAxis: {
              type: "category",
              data: weekly.map((w) => label(w.week)),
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
              trigger: "item",
              backgroundColor: ink.tip,
              borderColor: ink.grid,
              textStyle: { color: ink.text, fontSize: 12 },
              formatter: (p: { dataIndex: number }) => {
                const w = weekly[p.dataIndex];
                if (!w) return "";
                const d = document.createElement("div");
                const strong = document.createElement("strong");
                strong.textContent = `${w.deployments} deployment${w.deployments === 1 ? "" : "s"}`;
                d.append(
                  strong,
                  document.createElement("br"),
                  `${w.changes} transports · week of ${label(w.week)}`,
                );
                return d;
              },
            },
            series: [
              {
                type: "bar",
                data: weekly.map((w) => w.deployments),
                barMaxWidth: 24,
                itemStyle: { color: ink.bar, borderRadius: [4, 4, 0, 0] },
                emphasis: { itemStyle: { opacity: 0.85 } },
              },
            ],
          },
          true,
        );
      };
      paint();
      const media = window.matchMedia("(prefers-color-scheme: dark)");
      const onResize = () => c.resize();
      media.addEventListener("change", paint);
      window.addEventListener("triage-theme", paint);
      window.addEventListener("resize", onResize);
      cleanup = () => {
        media.removeEventListener("change", paint);
        window.removeEventListener("triage-theme", paint);
        window.removeEventListener("resize", onResize);
        c.dispose();
        chart.current = undefined;
      };
    })().catch(() => {
      if (live) setFailed(true);
    });
    return () => {
      live = false;
      cleanup();
    };
  }, [visible, table, weekly, target]);

  const total = weekly.reduce((n, w) => n + w.deployments, 0);
  return (
    <figure className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <figcaption className="text-sm font-medium">Deployments per week</figcaption>
        <Button variant="ghost" size="sm" onClick={() => setTable((t) => !t)} aria-pressed={table}>
          {table ? <BarChart3 aria-hidden="true" /> : <Table2 aria-hidden="true" />}
          {table ? "Chart" : "Table"}
        </Button>
      </div>
      {table || failed ? (
        <div className="max-h-56 overflow-y-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Deployments and transports per week into {target}</caption>
            <thead>
              <tr className="text-left text-xs text-ink-subtle">
                <th scope="col" className="py-1 font-semibold">
                  Week of
                </th>
                <th scope="col" className="py-1 text-right font-semibold">
                  Deployments
                </th>
                <th scope="col" className="py-1 text-right font-semibold">
                  Transports
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {weekly.map((w) => (
                <tr key={w.week} className="border-t border-border">
                  <td className="py-1">{label(w.week)}</td>
                  <td className="py-1 text-right">{w.deployments}</td>
                  <td className="py-1 text-right">{w.changes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={box}
          className="h-40 w-full"
          role="img"
          aria-label={`Deployments per week into ${target}: ${total} in ${weekly.length} weeks. The table view lists every week.`}
        />
      )}
    </figure>
  );
}
