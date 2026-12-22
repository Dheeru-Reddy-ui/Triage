"use client";
import { useQuery } from "@tanstack/react-query";
import { Button, Panel } from "@triage/ui";
import { useState } from "react";
import { api } from "@/lib/client-api";

type Mapping = Record<"ref" | "ticket" | "author" | "description", string>;
type Preview = {
  headers: string[];
  mapping: Mapping;
  rows: (Mapping & { valid: boolean; line: number })[];
  digest: string;
  imported: number;
};
const fields = ["ref", "ticket", "author", "description"] as const;
const control = "rounded-md border border-border bg-surface px-3 py-2 text-sm";
export default function Charm() {
  const [csv, setCsv] = useState("");
  const [view, setView] = useState<Preview>();
  const [map, setMap] = useState<Mapping>();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const history = useQuery({
    queryKey: ["charm-imports"],
    queryFn: () =>
      api<{ items: Mapping[]; links: { ref: string; ticket: string; status: string }[] }>("/imports"),
  });
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setMsg("");
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }
  function preview(confirm?: string) {
    return run(async () => {
      const data = await api<Preview>("/changes/import", {
        method: "POST",
        body: { csv, mapping: map, confirm },
      });
      setView(data);
      setMap(data.mapping);
      if (data.imported) {
        setMsg("Imported " + data.imported + " change records.");
        await history.refetch();
      }
    });
  }
  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-6 px-4 py-8">
      <h1 className="text-2xl font-semibold">ChaRM migration</h1>
      <p className="text-sm">
        Import transport metadata for ticket tracking. Source and import history stay in your SAP landscape.
      </p>
      <Panel id="source" title="1. Select a CSV export">
        <label className="flex flex-col gap-2 text-sm">
          ChaRM export (up to 1,000 rows)
          <input
            type="file"
            accept=".csv"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              setView(undefined);
              setMap(undefined);
              setCsv("");
              if (file)
                void run(async () => {
                  if (file.size > 500000) throw new Error("Use a CSV under 500 KB");
                  setCsv(await file.text());
                });
            }}
          />
        </label>
        <Button className="mt-4" disabled={!csv || busy} onClick={() => preview()}>
          Preview mapping
        </Button>
      </Panel>
      {map && view && !view.imported ? (
        <Panel id="mapping" title="2. Match columns and review rows">
          <div className="grid gap-3 sm:grid-cols-2">
            {fields.map((k) => (
              <label key={k} className="flex flex-col gap-1 text-sm">
                {k === "ref" ? "Transport" : k}
                <select
                  className={control}
                  disabled={busy}
                  value={map[k]}
                  onChange={(e) => setMap({ ...map, [k]: e.target.value })}
                >
                  <option value="">Select column</option>
                  {view.headers.map((h) => (
                    <option key={h}>{h}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div className="my-4 max-h-80 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  {["Row", ...fields, "Validation"].map((k) => (
                    <th key={k} className="p-2">
                      {k}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {view.rows.map((r) => (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    {fields.map((k) => (
                      <td className="p-2" key={k}>
                        {r[k]}
                      </td>
                    ))}
                    <td>{r.valid ? "Ready" : "Check fields or duplicate"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button
            disabled={
              busy || fields.some((k) => map[k] !== view.mapping[k]) || view.rows.some((r) => !r.valid)
            }
            onClick={() => preview(view.digest)}
          >
            Import {view.rows.length} records
          </Button>
          <p className="mt-2 text-sm">After changing a column, preview the mapping again.</p>
        </Panel>
      ) : null}
      <Panel id="sync" title="Link or refresh a ticket">
        <form
          className="flex flex-wrap gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void run(async () => {
              const result = await api<{ status: string }>(
                "/changes/" + encodeURIComponent(String(f.get("ref"))) + "/ticket",
                { method: "POST", body: { provider: f.get("provider"), ticket: f.get("ticket") } },
              );
              setMsg("Ticket status · " + result.status);
              await history.refetch();
            });
          }}
        >
          <input name="ref" required className={control} aria-label="Transport ID" placeholder="K4DK900231" />
          <select className={control} name="provider" aria-label="Provider">
            <option value="jira">Jira Cloud</option>
            <option value="servicenow">ServiceNow</option>
          </select>
          <input
            name="ticket"
            required
            className={control}
            aria-label="Ticket number"
            placeholder="SAP-123"
          />
          <Button type="submit" disabled={busy}>
            Sync ticket
          </Button>
        </form>
      </Panel>
      {error ? <p role="alert">{error}</p> : <p role="status">{busy ? "Working…" : msg}</p>}
      <Panel id="history" title="Imported records">
        {history.error ? <p role="alert">{history.error.message}</p> : null}
        {history.data?.items.map((r) => (
          <p key={r.ref} className="py-2 text-sm">
            {r.ref} · {r.description} · {r.author} · {r.ticket}
          </p>
        ))}
        {history.data?.links.map((r) => (
          <p className="text-sm" key={r.ref}>
            {r.ref} · {r.ticket} · {r.status}
          </p>
        ))}
      </Panel>
    </main>
  );
}
