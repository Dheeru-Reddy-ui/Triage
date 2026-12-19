import { cookies } from "next/headers";
import type { Me } from "./me";

export function apiBase(): string {
  return process.env.TRIAGE_API_URL ?? "http://localhost:8040";
}

/** A server-side API call on behalf of the visitor: their cookies (session, workspace, persona) go along. */
export async function apiFetch(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const jar = await cookies();
  const headers = new Headers(init.headers);
  const cookie = jar
    .getAll()
    .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
    .join("; ");
  if (cookie) headers.set("cookie", cookie);
  // A freshly started API parses the replayed history's code for about a minute and can pause for a
  // few seconds at a time meanwhile, so a read waits up to 15 seconds before it counts as unanswered.
  const { timeoutMs = 15_000, ...rest } = init;
  return fetch(`${apiBase()}${path}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
    ...rest,
    headers,
  });
}

/** `timeoutMs`: longer for reads that may wait for the API to load a system's code (the first one after a start). */
export async function apiJson<T>(path: string, timeoutMs?: number): Promise<T | undefined> {
  try {
    const res = await apiFetch(path, timeoutMs ? { timeoutMs } : {});
    return res.ok ? ((await res.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

/** A read that says why it failed: the API's status, or that it didn't answer in time, or at all. */
export type ApiRead<T> = { ok: true; data: T } | { ok: false; status: number | "timeout" | "unreachable" };

export async function apiRead<T>(path: string, timeoutMs?: number): Promise<ApiRead<T>> {
  try {
    const res = await apiFetch(path, timeoutMs ? { timeoutMs } : {});
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, data: (await res.json()) as T };
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return {
      ok: false,
      status: name === "TimeoutError" || name === "AbortError" ? "timeout" : "unreachable",
    };
  }
}

/** Who the visitor is: null when they aren't signed in, undefined when the API can't be reached. */
export async function getMe(): Promise<Me | null | undefined> {
  try {
    const res = await apiFetch("/v1/me");
    if (res.status === 401) return null;
    return res.ok ? ((await res.json()) as Me) : undefined;
  } catch {
    return undefined;
  }
}
