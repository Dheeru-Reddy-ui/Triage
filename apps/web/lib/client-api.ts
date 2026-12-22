"use client";

/** Browser calls to this origin's /v1 (rewritten to the API), with the session cookie. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/v1${path}`, {
    method: init.method ?? "GET",
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: "same-origin",
  });
  if (res.status === 204) return undefined as T;
  // A proxy can close a response after sending the 200 headers. Reject the read so
  // TanStack Query retries it instead of caching a fabricated successful value.
  const json = (await res.json().catch(() => {
    if (res.ok) throw new ApiError("Incomplete API response", 502, "invalid_response");
    return {};
  })) as {
    error?: string;
    code?: string;
    details?: Record<string, unknown>;
  };
  if (!res.ok)
    throw new ApiError(
      json?.error ?? `request failed (${res.status})`,
      res.status,
      json?.code,
      json?.details,
    );
  return json as T;
}

/** A refused call: the API's message, its status and code, and any details (a policy's findings). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string | undefined,
    readonly details?: Record<string, unknown> | undefined,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Sets a cookie the API reads (workspace, persona) for a year, on this origin only. */
export function setPreference(name: "triage_workspace" | "triage_persona", value: string) {
  // biome-ignore lint/suspicious/noDocumentCookie: a plain preference cookie, read by the API.
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`;
}
