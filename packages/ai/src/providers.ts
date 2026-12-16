/**
 * OpenAI-compatible chat completions over fetch: NVIDIA, Groq, OpenRouter, Z.ai, Ollama and the
 * LiteLLM gateway all speak it. Errors are classified so the router knows whether to retry the same
 * model, move to the next one, or open a breaker.
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  /** JSON schema for providers that enforce one (response_format json_schema). */
  jsonSchema?: { name: string; schema: Record<string, unknown> } | undefined;
  /** Extra body fields, e.g. the gateway's per-request switches. */
  extra?: Record<string, unknown> | undefined;
}

export interface ChatResponse {
  text: string;
  status: number;
  headers: Headers;
  latencyMs: number;
  usage?: { promptTokens?: number; completionTokens?: number } | undefined;
}

export type ErrorKind = "auth" | "rate_limit" | "server" | "timeout" | "network" | "bad_request";

export class ProviderError extends Error {
  constructor(
    readonly kind: ErrorKind,
    message: string,
    readonly status?: number,
    readonly headers?: Headers,
  ) {
    super(message);
    this.name = "ProviderError";
  }

  /** Worth another try on the same model. */
  get retryable(): boolean {
    return (
      this.kind === "rate_limit" ||
      this.kind === "server" ||
      this.kind === "timeout" ||
      this.kind === "network"
    );
  }
}

export interface Endpoint {
  baseUrl: string;
  apiKey?: string | undefined;
}

export interface CallOptions {
  timeoutMs?: number;
  fetch?: typeof fetch;
}

function kindOf(status: number): ErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "server";
  return "bad_request";
}

function headersOf(ep: Endpoint): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  if (ep.apiKey) h.authorization = `Bearer ${ep.apiKey}`;
  return h;
}

async function send(url: string, init: RequestInit, opts: CallOptions): Promise<Response> {
  try {
    return await (opts.fetch ?? fetch)(url, {
      ...init,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
    });
  } catch (e) {
    const err = e as Error;
    if (err.name === "TimeoutError" || err.name === "AbortError")
      throw new ProviderError("timeout", "the provider did not answer in time");
    throw new ProviderError("network", `network error: ${err.message}`);
  }
}

export async function chat(ep: Endpoint, req: ChatRequest, opts: CallOptions = {}): Promise<ChatResponse> {
  const started = performance.now();
  const body: Record<string, unknown> = {
    model: req.model,
    messages: req.messages,
    temperature: req.temperature ?? 0,
    max_tokens: req.maxTokens ?? 2048,
    stream: false,
  };
  if (req.extra) Object.assign(body, req.extra);
  if (req.jsonSchema)
    body.response_format = {
      type: "json_schema",
      json_schema: { name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: true },
    };
  const res = await send(
    `${ep.baseUrl.replace(/\/$/, "")}/chat/completions`,
    { method: "POST", headers: headersOf(ep), body: JSON.stringify(body) },
    opts,
  );
  const latencyMs = Math.round(performance.now() - started);
  if (!res.ok) {
    // Error bodies can echo the request; keep only a short, key-free reason.
    const detail = (await res.text().catch(() => ""))
      .replace(/(sk|nvapi|gsk)[-_][A-Za-z0-9_-]{8,}/g, "[key]")
      .slice(0, 200);
    throw new ProviderError(
      kindOf(res.status),
      `HTTP ${res.status}${detail ? `: ${detail}` : ""}`,
      res.status,
      res.headers,
    );
  }
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null; reasoning_content?: string | null } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const msg = json.choices?.[0]?.message;
  const text = msg?.content ?? "";
  if (!text)
    throw new ProviderError("server", "the provider returned an empty answer", res.status, res.headers);
  return {
    text,
    status: res.status,
    headers: res.headers,
    latencyMs,
    usage: json.usage
      ? { promptTokens: json.usage.prompt_tokens, completionTokens: json.usage.completion_tokens }
      : undefined,
  };
}

/** GET /models: the model IDs a provider currently serves (the health watcher's first check). */
export async function listModels(ep: Endpoint, opts: CallOptions = {}): Promise<string[]> {
  const res = await send(`${ep.baseUrl.replace(/\/$/, "")}/models`, { headers: headersOf(ep) }, opts);
  if (!res.ok)
    throw new ProviderError(kindOf(res.status), `HTTP ${res.status} listing models`, res.status, res.headers);
  const json = (await res.json()) as {
    data?: Array<{ id?: string }>;
    models?: Array<{ name?: string; model?: string }>;
  };
  if (Array.isArray(json.data)) return json.data.map((m) => m.id ?? "").filter(Boolean);
  // Ollama's native /api/tags shape, in case the base URL points there.
  return (json.models ?? []).map((m) => m.model ?? m.name ?? "").filter(Boolean);
}
