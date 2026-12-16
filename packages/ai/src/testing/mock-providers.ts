import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { loadRoles, type RoleRegistry } from "../roles";

/**
 * A stand-in for every provider in roles.yaml on one local port: `/<provider>/v1/chat/completions`
 * and `/<provider>/v1/models`, OpenAI-compatible like the real ones. It enforces keys and the
 * providers' published request limits the way the real services do (401, 429 with Retry-After),
 * on the test's clock, and records every request so a test can count what reached a provider.
 */

export interface ChatBody {
  model: string;
  messages: Array<{ role: string; content: string }>;
  response_format?: unknown;
  max_tokens?: number;
  temperature?: number;
  /** LiteLLM's per-request switches, when the call came through the gateway. */
  disable_fallbacks?: boolean;
  num_retries?: number;
}

export interface MockCall {
  provider: string;
  kind: "chat" | "models";
  model?: string | undefined;
  status: number;
  at: number;
  body?: ChatBody | undefined;
}

export interface Reply {
  status?: number;
  content?: string;
  headers?: Record<string, string>;
  delayMs?: number;
}

export type Responder = (provider: string, body: ChatBody) => Reply;

/** A review answer that passes the schema, citing a line the tests' evidence has. */
export const REVIEW = {
  decision: "WARN",
  summary: "The pricing routine drops the error branch of the BAPI call.",
  findings: [
    {
      severity: "WARN",
      category: "error_handling",
      object: "PROG:ZR_SD_PRICING",
      line: 8,
      message: "The return table of BAPI_PRICES_CONDITIONS is never checked.",
      citations: ["PROG:ZR_SD_PRICING:8"],
    },
  ],
  confidence: 0.72,
};

/** Answers each prompt the way a good model would. */
export const goodResponder: Responder = (_provider, body) => {
  const system = body.messages.find((m) => m.role === "system")?.content ?? "";
  const user = body.messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
  if (system.includes("yes/no questions"))
    return { content: JSON.stringify({ answer: /get_discount|lv_where/.test(user) ? "yes" : "no" }) };
  if (system.includes("You check one claim"))
    return {
      content: JSON.stringify({
        agrees: true,
        reason: "Line 8 ignores the return table.",
        citations: ["PROG:ZR_SD_PRICING:8"],
      }),
    };
  if (!system) return { content: "OK" };
  return { content: JSON.stringify(REVIEW) };
};

const MINUTE = 60_000;

export class MockProviders {
  readonly calls: MockCall[] = [];
  /** The key each provider accepts; a provider missing here takes any request (Ollama). */
  readonly keys = new Map<string, string>();
  /** Model IDs each provider lists at GET /models. */
  readonly models = new Map<string, string[]>();
  /** Requests a minute per account, as the provider enforces it (NVIDIA: 40 across all models). */
  readonly accountRpm = new Map<string, number>();
  /** Requests a minute per model ("provider|model"), as the provider enforces it (Groq: 10). */
  readonly modelRpm = new Map<string, number>();
  responder: Responder = goodResponder;
  url = "";
  private server: Server | undefined;
  private readonly sockets = new Set<import("node:net").Socket>();

  constructor(readonly clock: () => number = Date.now) {}

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e: Error) => {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: e.message } }));
      });
    });
    this.server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((resolve) => this.server?.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  /** The roles.yaml registry with every provider pointed at this server. */
  registry(base: RoleRegistry = loadRoles()): RoleRegistry {
    const providers: RoleRegistry["providers"] = {};
    for (const [name, p] of Object.entries(base.providers))
      providers[name] = { ...p, baseUrl: `${this.url}/${name}/v1`, baseUrlEnv: undefined };
    return { providers, roles: base.roles };
  }

  /** Revokes a provider's key: every request with the old key now gets 401. */
  revoke(provider: string): void {
    this.keys.set(provider, `revoked-${provider}-${Math.random()}`);
  }

  count(filter: Partial<Pick<MockCall, "provider" | "model" | "status" | "kind">> = {}): number {
    return this.calls.filter(
      (c) =>
        (filter.provider === undefined || c.provider === filter.provider) &&
        (filter.model === undefined || c.model === filter.model) &&
        (filter.status === undefined || c.status === filter.status) &&
        (filter.kind === undefined || c.kind === filter.kind),
    ).length;
  }

  /** Requests the provider counted against a limit in the minute before `now` (not 401s or 429s). */
  private used(now: number, provider: string, model?: string): number {
    return this.calls.filter(
      (c) =>
        c.kind === "chat" &&
        c.status !== 401 &&
        c.status !== 429 &&
        c.provider === provider &&
        (model === undefined || c.model === model) &&
        c.at > now - MINUTE,
    ).length;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const m = /^\/([a-z]+)\/v1\/(chat\/completions|models)$/.exec(req.url ?? "");
    if (!m) {
      res.writeHead(404).end();
      return;
    }
    const provider = m[1] as string;
    const kind = m[2] === "models" ? "models" : "chat";
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body =
      kind === "chat" ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as ChatBody) : undefined;
    const now = this.clock();
    const record = (status: number) =>
      this.calls.push({ provider, kind, model: body?.model, status, at: now, body });
    const send = (status: number, json: unknown, headers: Record<string, string> = {}) => {
      record(status);
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(json));
    };

    const wanted = this.keys.get(provider);
    if (wanted !== undefined && req.headers.authorization !== `Bearer ${wanted}`) {
      send(401, { error: { message: "Authentication failed: invalid or revoked API key" } });
      return;
    }
    if (kind === "models") {
      send(200, {
        object: "list",
        data: (this.models.get(provider) ?? []).map((id) => ({ id, object: "model" })),
      });
      return;
    }
    const chat = body as ChatBody;
    const account = this.accountRpm.get(provider);
    const perModel = this.modelRpm.get(`${provider}|${chat.model}`);
    if (
      (account !== undefined && this.used(now, provider) >= account) ||
      (perModel !== undefined && this.used(now, provider, chat.model) >= perModel)
    ) {
      send(429, { error: { message: "Rate limit reached" } }, { "retry-after": "60" });
      return;
    }
    const reply = this.responder(provider, chat);
    if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
    const status = reply.status ?? 200;
    if (status !== 200) {
      send(status, { error: { message: reply.content ?? `HTTP ${status}` } }, reply.headers);
      return;
    }
    send(
      200,
      {
        id: `chatcmpl-${this.calls.length}`,
        object: "chat.completion",
        model: chat.model,
        choices: [
          { index: 0, message: { role: "assistant", content: reply.content ?? "" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
      },
      reply.headers,
    );
  }
}

/** Test keys (not real ones) for every keyed provider in a registry, as a key resolver and an env map. */
export function testKeys(registry: RoleRegistry): Record<string, string> {
  const env: Record<string, string> = {};
  for (const p of Object.values(registry.providers)) if (p.keyEnv) env[p.keyEnv] = `test-${p.name}-key-0000`;
  return env;
}

/** A clock the test moves by hand; `sleep` advances it instead of waiting. */
export function fakeTime(start = Date.parse("2026-12-15T10:00:00Z")) {
  const t = { now: start };
  return {
    t,
    clock: () => t.now,
    sleep: async (ms: number) => {
      t.now += ms;
    },
  };
}
