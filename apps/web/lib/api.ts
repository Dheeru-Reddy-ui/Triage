/** Server-side reads from the TRiage API. */

export interface ChangeList {
  systems: Array<{ sid: string; role: string; client: string }>;
  changes: Array<{
    id: string;
    kind: string;
    author: string;
    ticket?: string;
    description: string;
    status: string;
    exportedAt?: string;
    objects: string[];
  }>;
}

export function apiBase(): string {
  return process.env.TRIAGE_API_URL ?? "http://localhost:8040";
}

export async function fetchChanges(): Promise<ChangeList | undefined> {
  try {
    const res = await fetch(`${apiBase()}/v1/changes`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    return res.ok ? ((await res.json()) as ChangeList) : undefined;
  } catch {
    return undefined;
  }
}
