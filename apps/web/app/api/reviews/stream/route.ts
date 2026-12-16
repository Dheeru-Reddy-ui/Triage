/**
 * Same-origin proxy for the API's live review trace (server-sent events), so the browser needs no
 * cross-origin access to the API. The visitor's cookies go along, and so does Sec-Fetch-Site, which
 * the API uses to refuse a review started from another site.
 */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const change = url.searchParams.get("change") ?? "";
  const target = url.searchParams.get("target") ?? "";
  const base = process.env.TRIAGE_API_URL ?? "http://localhost:8040";
  const headers: Record<string, string> = { accept: "text/event-stream" };
  for (const h of ["cookie", "sec-fetch-site", "x-workspace-id"]) {
    const v = request.headers.get(h);
    if (v) headers[h] = v;
  }
  const upstream = await fetch(
    `${base}/v1/reviews/stream?change=${encodeURIComponent(change)}&target=${encodeURIComponent(target)}`,
    { cache: "no-store", signal: request.signal, headers },
  ).catch(() => undefined);
  if (!upstream?.ok || !upstream.body) {
    let error = upstream ? `the API answered ${upstream.status}` : "the API is not reachable";
    if (upstream && !upstream.ok)
      error =
        ((await upstream.json().catch(() => undefined)) as { error?: string } | undefined)?.error ?? error;
    return new Response(`event: error\ndata: ${JSON.stringify({ error })}\n\n`, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
    });
  }
  return new Response(upstream.body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
