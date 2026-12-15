import { connection } from "next/server";

type ApiStatus = { ok: true; version: string; aiMode: string } | { ok: false };

async function apiStatus(): Promise<ApiStatus> {
  const base = process.env.TRIAGE_API_URL ?? "http://localhost:8040";
  try {
    const res = await fetch(`${base}/v1/meta`, { cache: "no-store", signal: AbortSignal.timeout(1500) });
    if (!res.ok) return { ok: false };
    const meta = (await res.json()) as { version: string; aiMode: string };
    return { ok: true, version: meta.version, aiMode: meta.aiMode };
  } catch {
    return { ok: false };
  }
}

const principles = [
  {
    title: "Rules decide",
    body: "Fourteen deterministic checks run first. Their result is the floor: nothing can lower it.",
  },
  {
    title: "AI explains, with evidence",
    body: "Free open-weight models add findings only with citations a validator re-reads, and a second lab must confirm any new block.",
  },
  {
    title: "Releases leave a trail",
    body: "Passkey approvals, durable workflows and a hash-chained audit log you can verify yourself.",
  },
];

export default async function Home() {
  await connection();
  const api = await apiStatus();
  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-12 px-6 py-16">
      <header className="flex flex-col gap-4">
        <p className="font-mono text-sm text-zinc-500">TRiage</p>
        <h1 className="text-4xl font-semibold tracking-tight">The agentic release gate for SAP</h1>
        <p className="max-w-2xl text-lg text-zinc-600 dark:text-zinc-400">
          Every transport, iFlow and MTA gets checked against the system it is about to land in, before it
          moves.
        </p>
      </header>

      <section className="grid gap-4 sm:grid-cols-3">
        {principles.map((p) => (
          <article key={p.title} className="rounded-lg border border-zinc-200 p-5 dark:border-zinc-800">
            <h2 className="font-medium">{p.title}</h2>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{p.body}</p>
          </article>
        ))}
      </section>

      <section
        className="rounded-lg border border-zinc-200 p-5 text-sm dark:border-zinc-800"
        aria-label="Service status"
      >
        <h2 className="font-medium">Status</h2>
        <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1">
          <dt className="text-zinc-500">API</dt>
          <dd>{api.ok ? `up, version ${api.version}, AI mode ${api.aiMode}` : "not reachable"}</dd>
          <dt className="text-zinc-500">Build</dt>
          <dd>walking skeleton (phase P0)</dd>
        </dl>
      </section>
    </main>
  );
}
