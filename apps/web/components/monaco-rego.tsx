"use client";

import Editor, { type BeforeMount, loader, type OnMount } from "@monaco-editor/react";
import { useEffect, useRef, useState } from "react";
import { resolvedTheme } from "@/lib/theme";

// Self-hosted: Monaco's AMD build is copied to /vendor by scripts/vendor.mjs, so no CDN is involved.
loader.config({ paths: { vs: "/vendor/monaco/vs" } });

export interface EditorProblem {
  line?: number | undefined;
  col?: number | undefined;
  message: string;
}

/** Rego v1 for Monarch: keywords, strings, raw strings, numbers, comments, operators. */
const rego = {
  keywords: [
    "package",
    "import",
    "default",
    "else",
    "not",
    "some",
    "in",
    "every",
    "if",
    "contains",
    "with",
    "as",
    "true",
    "false",
    "null",
  ],
  tokenizer: {
    root: [
      [/#.*$/, "comment"],
      [/[a-zA-Z_]\w*/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
      [/"/, "string", "@string"],
      [/`[^`]*`/, "string"],
      [/\d+(\.\d+)?/, "number"],
      [/:=|==|!=|<=|>=|[=<>+\-*/%|&]/, "operator"],
      [/[{}()[\]]/, "@brackets"],
    ],
    string: [
      [/[^\\"]+/, "string"],
      [/\\./, "string.escape"],
      [/"/, "string", "@pop"],
    ],
  },
};

const setup: BeforeMount = (monaco) => {
  if (monaco.languages.getLanguages().some((l: { id: string }) => l.id === "rego")) return;
  monaco.languages.register({ id: "rego", extensions: [".rego"] });
  // biome-ignore lint/suspicious/noExplicitAny: Monarch's grammar type is loose by design.
  monaco.languages.setMonarchTokensProvider("rego", rego as any);
};

/**
 * The policy editor (plan P9): Monaco with Rego highlighting, the file's problems as markers, and
 * read-only for people who can't change the policy. Loaded only on the policy screen.
 */
export default function RegoEditor({
  path,
  value,
  onChange,
  problems,
  readOnly,
  height = 480,
}: {
  path: string;
  value: string;
  onChange: (v: string) => void;
  problems: EditorProblem[];
  readOnly: boolean;
  height?: number;
}) {
  const [theme, setTheme] = useState<"vs" | "vs-dark">("vs");
  const mounted = useRef<{ editor: Parameters<OnMount>[0]; monaco: Parameters<OnMount>[1] } | null>(null);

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

  useEffect(() => {
    const m = mounted.current;
    const model = m?.editor.getModel();
    if (!m || !model) return;
    m.monaco.editor.setModelMarkers(
      model,
      "triage-policy",
      problems.map((p) => {
        const line = Math.max(1, Math.min(p.line ?? 1, model.getLineCount()));
        return {
          severity: m.monaco.MarkerSeverity.Error,
          message: p.message,
          startLineNumber: line,
          startColumn: p.col ?? 1,
          endLineNumber: line,
          endColumn: model.getLineMaxColumn(line),
        };
      }),
    );
  });

  return (
    <Editor
      height={height}
      path={path}
      language={path.endsWith(".json") ? "json" : "rego"}
      value={value}
      theme={theme}
      beforeMount={setup}
      onMount={(editor, monaco) => {
        mounted.current = { editor, monaco };
      }}
      // Read-only, @monaco-editor/react sets the new file's text with setValue when the path changes,
      // which reports a change: there is nothing to record then.
      onChange={readOnly ? undefined : (v) => onChange(v ?? "")}
      options={{
        readOnly,
        minimap: { enabled: false },
        fontSize: 13,
        scrollBeyondLastLine: false,
        tabSize: 4,
        insertSpaces: false,
        renderWhitespace: "boundary",
        ariaLabel: `Policy file ${path}`,
      }}
    />
  );
}
