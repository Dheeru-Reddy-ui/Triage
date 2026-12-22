import { Button, Card, CardContent, CardHeader, CardTitle, Logo, StatusPill } from "@triage/ui";
import { ArrowRight } from "lucide-react";
import { connection } from "next/server";
import { ThemeToggle } from "@/components/theme-toggle";
import { fetchEvalReport } from "@/lib/evals";
import type { Persona } from "@/lib/me";
import { DEMO_RELEASE, HERO } from "@/lib/nav";

type ApiStatus = { ok: true; version: string; aiMode: string } | { ok: false };

// A stopped API fails these reads at once; a busy one (the first minute after it starts, while it
// parses the replayed history) can pause for a few seconds, so the page waits up to five.
const API_WAIT_MS = 5000;

async function apiStatus(): Promise<ApiStatus> {
  const base = process.env.TRIAGE_API_URL ?? "http://localhost:8040";
  try {
    const res = await fetch(`${base}/v1/meta`, {
      cache: "no-store",
      signal: AbortSignal.timeout(API_WAIT_MS),
    });
    if (!res.ok) return { ok: false };
    const meta = (await res.json()) as { version: string; aiMode: string };
    return { ok: true, version: meta.version, aiMode: meta.aiMode };
  } catch {
    return { ok: false };
  }
}

const flow = [
  ["Rules decide", "14 deterministic checks against the target system. Their decision is the floor."],
  ["Screen", "Prompt Guard and a pattern screen flag text that tries to instruct the reviewer."],
  ["Agent reads", "A free open-weight model investigates with read-only tools, at most 8 steps."],
  ["Citations re-read", "Every claim cites a line or a tool result; unsupported claims are dropped."],
  ["Second lab", "A new BLOCK counts only if a model from another lab confirms it."],
  ["Merge", "The AI can raise severity, never lower it. Unsure means a human looks."],
];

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

/** Where each persona's demo opens: the screen that person would go to first (B.1). */
const LANDS: Record<string, string> = {
  priya: `/app/changes/${HERO.change}?target=${HERO.target}`,
  meera: `/app/releases/next?changes=${DEMO_RELEASE.join(",")}`,
  arjun: `/app/releases/next?changes=${DEMO_RELEASE.join(",")}`,
  sara: "/app/changes?stage=waiting",
  daniel: "/app/reviews",
  kiran: "/app/settings",
};

async function personas(): Promise<Persona[]> {
  const base = process.env.TRIAGE_API_URL ?? "http://localhost:8040";
  try {
    const res = await fetch(`${base}/v1/demo/personas`, {
      cache: "no-store",
      signal: AbortSignal.timeout(API_WAIT_MS),
    });
    return res.ok ? ((await res.json()) as { personas: Persona[] }).personas : [];
  } catch {
    return [];
  }
}

const demoHref = (persona: string, next: string) =>
  `/demo?persona=${encodeURIComponent(persona)}&next=${encodeURIComponent(next)}`;

export default async function Home() {
  await connection();
  const [api, people, report] = await Promise.all([apiStatus(), personas(), fetchEvalReport()]);
  const h = report?.heldout?.metrics;
  const g = report?.sets.G?.metrics;
  const ratio = (v?: { k: number; n: number }) => (v ? v.k + "/" + v.n : "Pending");
  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-12 px-6 py-16">
      <header className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <Logo />
          <ThemeToggle />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">The agentic release gate for SAP</h1>
        <p className="max-w-2xl text-lg text-ink-muted">
          Every transport, iFlow and MTA gets checked against the system it is about to land in, before it
          moves.
        </p>
        <div className="flex flex-wrap gap-2">
          <StatusPill decision="PASS" />
          <StatusPill decision="WARN" needsHuman />
          <StatusPill decision="BLOCK" />
        </div>
        <div className="flex flex-wrap gap-3">
          <Button asChild>
            <a href={demoHref("priya", "/app?tour=1")}>Try the live demo</a>
          </Button>
          <Button asChild variant="secondary">
            <a href="/sign-up">Create a free account</a>
          </Button>
          <Button asChild variant="ghost">
            <a href="/sign-in">Sign in</a>
          </Button>
        </div>
      </header>

      {people.length > 0 ? (
        <section aria-labelledby="roles" className="flex flex-col gap-3">
          <h2 id="roles" className="text-lg font-semibold tracking-tight">
            Or start the demo as someone in the release story
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {people.map((p) => (
              <li key={p.id}>
                <a
                  href={demoHref(p.id, LANDS[p.id] ?? "/app")}
                  className="group flex h-full flex-col gap-1 rounded-md border border-border bg-surface p-4 hover:border-accent"
                >
                  <span className="flex items-center justify-between gap-2 font-semibold">
                    {p.name}, {p.title}
                    <ArrowRight
                      aria-hidden="true"
                      className="size-4 text-ink-subtle group-hover:text-accent-text"
                    />
                  </span>
                  <span className="text-sm text-ink-muted">
                    {p.name} {p.does}.
                  </span>
                </a>
              </li>
            ))}
          </ul>
          <p className="text-xs text-ink-subtle">
            No account needed: each demo is your own workspace for 24 hours, and you can switch roles inside
            it.
          </p>
        </section>
      ) : null}

      <section aria-labelledby="how" className="flex flex-col gap-4">
        <h2 id="how" className="text-lg font-semibold tracking-tight">
          How a review works
        </h2>
        <ol className="grid gap-3 sm:grid-cols-3">
          {flow.map(([title, body], i) => (
            <li key={title} className="rounded-md border border-border bg-surface p-4">
              <p className="text-xs font-semibold text-ink-subtle">Step {i + 1}</p>
              <p className="font-semibold">{title}</p>
              <p className="text-sm text-ink-muted">{body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="evals" className="flex flex-col gap-3">
        <h2 id="evals" className="text-lg font-semibold tracking-tight">
          Evaluation results
        </h2>
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              <th>Dataset</th>
              <th>Decisions matched</th>
              <th>Blockers found</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-t border-border">
              <th className="py-3">Golden</th>
              <td>{ratio(g?.decisionAccuracy)}</td>
              <td>{ratio(g?.blockerRecall)}</td>
            </tr>
            <tr className="border-t border-border">
              <th className="py-3">Held-out</th>
              <td>{ratio(h?.decisionAccuracy)}</td>
              <td>{ratio(h?.blockerRecall)}</td>
            </tr>
          </tbody>
        </table>
        <p className="text-xs text-ink-subtle">
          The team wrote the golden set alongside the engine.{" "}
          <a className="underline" href="/evals">
            See confidence intervals, held-out results and misses
          </a>
          .
        </p>
      </section>

      <section className="grid gap-4 sm:grid-cols-3">
        {principles.map((p) => (
          <Card key={p.title}>
            <CardHeader>
              <CardTitle>{p.title}</CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-ink-muted">{p.body}</CardContent>
          </Card>
        ))}
      </section>

      <Card role="region" aria-label="Service status">
        <CardHeader>
          <CardTitle>Status</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
            <dt className="text-ink-subtle">API</dt>
            <dd>{api.ok ? `up, version ${api.version}, AI mode ${api.aiMode}` : "not reachable"}</dd>
            <dt className="text-ink-subtle">Build</dt>
            <dd>
              <a className="underline" href="/changelog">
                Phase 19 · Changelog
              </a>
            </dd>
          </dl>
        </CardContent>
      </Card>
      <nav aria-label="Resources" className="flex flex-wrap gap-5 text-sm underline">
        <a href="/docs">Getting started</a>
        <a href="/reference">API reference</a>
        <a href="/status">Service status</a>
      </nav>
    </main>
  );
}
