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
  const { timeoutMs = 5000, ...rest } = init;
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
