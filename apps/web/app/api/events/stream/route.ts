/**
 * Same-origin proxy for the API's workspace events (server-sent events), so the browser needs no
 * cross-origin access to the API. The visitor's cookies go along; the API decides what they may see.
 */
export async function GET(request: Request): Promise<Response> {
  const base = process.env.TRIAGE_API_URL ?? "http://localhost:8040";
  const headers: Record<string, string> = { accept: "text/event-stream" };
  for (const h of ["cookie", "x-workspace-id"]) {
    const v = request.headers.get(h);
    if (v) headers[h] = v;
  }
  const upstream = await fetch(`${base}/v1/events/stream`, {
    cache: "no-store",
    signal: request.signal,
    headers,
  }).catch(() => undefined);
  if (!upstream?.ok || !upstream.body)
    return new Response(null, {
      status: upstream?.status && upstream.status !== 200 ? upstream.status : 502,
    });
  return new Response(upstream.body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
