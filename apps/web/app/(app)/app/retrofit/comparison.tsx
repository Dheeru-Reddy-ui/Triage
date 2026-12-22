"use client";
import { Editor, loader } from "@monaco-editor/react";
import { useEffect, useState } from "react";
import { resolvedTheme } from "@/lib/theme";

loader.config({ paths: { vs: "/vendor/monaco/vs" } });
export default function Comparison({ panes }: { panes: [string, string | null][] }) {
  const [theme, setTheme] = useState("vs");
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
  return (
    <div className="grid min-w-0 gap-3 lg:grid-cols-3">
      {panes.map(([name, code]) => (
        <div key={name} className="min-w-0 overflow-hidden rounded-lg border border-border">
          <h3 className="bg-surface-muted px-3 py-2 text-sm font-medium">{name}</h3>
          {code === null ? (
            <p className="p-3 text-sm text-ink-muted">No source available</p>
          ) : (
            <Editor
              height={228}
              language="abap"
              theme={theme}
              value={code}
              loading={<pre className="overflow-auto p-3 text-xs">{code}</pre>}
              options={{
                ariaLabel: name,
                readOnly: true,
                domReadOnly: true,
                automaticLayout: true,
                scrollBeyondLastLine: false,
                wordWrap: "on",
                minimap: { enabled: false },
                lineNumbersMinChars: 2,
                folding: false,
                fontSize: 12,
                padding: { top: 10 },
                tabFocusMode: true,
              }}
            />
          )}
        </div>
      ))}
    </div>
  );
}
