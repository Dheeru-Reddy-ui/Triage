import type { QuotaSnapshot } from "./quota";

/**
 * Usage per workspace, provider and model for the usage page (plan D.9): calls, failures, cache
 * hits, tokens and latency per UTC day, next to each provider's remaining quota as its rate-limit
 * headers (or OpenRouter's /api/v1/key) last reported it. Keys never appear here.
 */

export interface UsageEvent {
  workspace: string;
  provider: string;
  model: string;
  outcome: "ok" | "invalid" | "error" | "cached";
  latencyMs: number;
  promptTokens?: number | undefined;
  completionTokens?: number | undefined;
  at?: number;
}

export interface UsageRow {
  day: string;
  provider: string;
  model: string;
  calls: number;
  ok: number;
  invalid: number;
  errors: number;
  cached: number;
  promptTokens: number;
  completionTokens: number;
  avgLatencyMs: number;
}

export class UsageLedger {
  private readonly rows = new Map<string, UsageRow & { workspace: string; latencyTotal: number }>();

  constructor(private readonly clock: () => number = Date.now) {}

  record(e: UsageEvent): void {
    const day = new Date(e.at ?? this.clock()).toISOString().slice(0, 10);
    const key = `${e.workspace}|${day}|${e.provider}|${e.model}`;
    let r = this.rows.get(key);
    if (!r) {
      r = {
        workspace: e.workspace,
        day,
        provider: e.provider,
        model: e.model,
        calls: 0,
        ok: 0,
        invalid: 0,
        errors: 0,
        cached: 0,
        promptTokens: 0,
        completionTokens: 0,
        avgLatencyMs: 0,
        latencyTotal: 0,
      };
      this.rows.set(key, r);
    }
    if (e.outcome === "cached") r.cached++;
    else {
      r.calls++;
      if (e.outcome === "ok") r.ok++;
      else if (e.outcome === "invalid") r.invalid++;
      else r.errors++;
      r.latencyTotal += e.latencyMs;
      r.avgLatencyMs = Math.round(r.latencyTotal / r.calls);
    }
    r.promptTokens += e.promptTokens ?? 0;
    r.completionTokens += e.completionTokens ?? 0;
  }

  rowsFor(workspace: string, day?: string): UsageRow[] {
    return [...this.rows.values()]
      .filter((r) => r.workspace === workspace && (!day || r.day === day))
      .map(({ workspace: _w, latencyTotal: _l, ...row }) => row)
      .sort(
        (a, b) =>
          a.day.localeCompare(b.day) ||
          a.provider.localeCompare(b.provider) ||
          a.model.localeCompare(b.model),
      );
  }
}

export interface UsagePage {
  workspace: string;
  day: string;
  providers: Array<
    QuotaSnapshot & {
      ownKey: boolean;
      calls: number;
      ok: number;
      errors: number;
      cached: number;
      tokens: number;
    }
  >;
  models: UsageRow[];
}

/** The data behind Settings → AI providers → Usage. */
export function usagePage(
  ledger: UsageLedger,
  quota: QuotaSnapshot[],
  workspace: string,
  ownKeys: ReadonlySet<string>,
  now = Date.now(),
): UsagePage {
  const day = new Date(now).toISOString().slice(0, 10);
  const models = ledger.rowsFor(workspace, day);
  return {
    workspace,
    day,
    providers: quota.map((q) => {
      const mine = models.filter((m) => m.provider === q.provider);
      return {
        ...q,
        ownKey: ownKeys.has(q.provider),
        calls: mine.reduce((s, m) => s + m.calls, 0),
        ok: mine.reduce((s, m) => s + m.ok, 0),
        errors: mine.reduce((s, m) => s + m.errors + m.invalid, 0),
        cached: mine.reduce((s, m) => s + m.cached, 0),
        tokens: mine.reduce((s, m) => s + m.promptTokens + m.completionTokens, 0),
      };
    }),
    models,
  };
}
