"use client";

import { DiffEditor, type DiffOnMount, loader } from "@monaco-editor/react";
import type { DiffLine, Selected, Severity } from "@triage/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { resolvedTheme } from "@/lib/theme";

// Self-hosted: Monaco's AMD build is copied to /vendor by scripts/vendor.mjs, so no CDN is involved.
loader.config({ paths: { vs: "/vendor/monaco/vs" } });

type Marks = Map<number, Array<{ id: string; severity: Severity }>>;

/** Both sides of a whole-file diff: the target's version (context and removed lines) and the change's. */
function sides(lines: DiffLine[]) {
  const original: string[] = [];
  const modified: string[] = [];
  for (const l of lines) {
    if (l.op !== "+") original.push(l.text);
    if (l.op !== "-") modified.push(l.text);
  }
  return { original: original.join("\n"), modified: modified.join("\n") };
}

/**
 * The editor view of one object's diff (I.4: Monaco diff with findings in the gutter): side by side,
 * ABAP highlighting, a dot in the glyph margin on each line with a finding. Clicking a dot opens its
 * evidence. Loaded only when someone asks for it.
 */
export default function MonacoDiff({
  lines,
  marks,
  onSelect,
  height = 420,
}: {
  lines: DiffLine[];
  marks: Marks;
  onSelect: (s: Selected) => void;
  height?: number;
}) {
  const { original, modified } = useMemo(() => sides(lines), [lines]);
  const [theme, setTheme] = useState<"vs" | "vs-dark">("vs");
  const select = useRef(onSelect);
  select.current = onSelect;

  useEffect(() => {
    const sync = () => setTheme(resolvedTheme() === "dark" ? "vs-dark" : "vs");
    sync();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", sync);
    window.addEventListener("triage-theme", sync);
    return () => {
      media.removeEventListener("change", sync);
      window.removeEventListener("triage-theme", sync);
    };
  }, []);

  const onMount: DiffOnMount = (editor, monaco) => {
    const right = editor.getModifiedEditor();
    right.createDecorationsCollection(
      [...marks.entries()].map(([line, ms]) => {
        const worst = ms.some((m) => m.severity === "BLOCK")
          ? "block"
          : ms.some((m) => m.severity === "WARN")
            ? "warn"
            : "info";
        return {
          range: new monaco.Range(line, 1, line, 1),
          options: {
            isWholeLine: true,
            glyphMarginClassName: `tr-glyph tr-glyph-${worst}`,
            glyphMarginHoverMessage: {
              value: `${ms.length} finding${ms.length === 1 ? "" : "s"}: click to see the evidence`,
            },
            className: `tr-line-${worst}`,
          },
        };
      }),
    );
    right.onMouseDown((e) => {
      if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
      const line = e.target.position?.lineNumber;
      const first = line ? marks.get(line)?.[0] : undefined;
      if (!first) return;
      const [kind, index] = first.id.split("-");
      select.current({ kind: kind as "gate" | "ai", index: Number(index) });
    });
  };

  return (
    <DiffEditor
      height={height}
      language="abap"
      original={original}
      modified={modified}
      theme={theme}
      onMount={onMount}
      loading={<p className="p-4 text-sm text-ink-muted">Loading the editor…</p>}
      options={{
        readOnly: true,
        originalEditable: false,
        glyphMargin: true,
        renderSideBySide: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        automaticLayout: true,
        fontFamily: "'Roboto Mono Variable', 'Roboto Mono', ui-monospace, monospace",
        fontSize: 12,
        renderOverviewRuler: true,
        accessibilitySupport: "auto",
        ariaLabel: "Diff of the object: the target's version on the left, the change's on the right",
      }}
    />
  );
}
