import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

/**
 * One zod schema per process. Every app calls `loadEnv("<app>")` before it does anything else,
 * so a missing or malformed variable fails at startup with a readable list, not at the first request.
 */

const port = (def: number) => z.coerce.number().int().min(1).max(65535).default(def);
const optionalSecret = z
  .string()
  .optional()
  .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined));

const base = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "silent"]).default("info"),
  // Interface to bind. Loopback by default so a laptop never exposes dev servers; containers set 0.0.0.0.
  HOST: z.string().default("127.0.0.1"),
  TRIAGE_PUBLIC_URL: z.url().default("http://localhost:3040"),
  TRIAGE_API_URL: z.url().default("http://localhost:8040"),
});

const database = z.object({
  DATABASE_URL: z
    .string()
    .min(
      1,
      "DATABASE_URL is required: pglite:./data/pglite for an embedded development database, or postgres://… (see docs/adr/ADR-005).",
    ),
});

const temporal = z.object({
  TEMPORAL_ADDRESS: z.string().default("localhost:7240"),
  TEMPORAL_NAMESPACE: z.string().default("default"),
  TEMPORAL_TASK_QUEUE: z.string().default("triage"),
  // Where release workflows run (ADR-023): TRiage's engine in the API process (embedded, development)
  // or on apps/worker (worker), or a Temporal cluster with apps/worker polling its task queue
  // (temporal); off runs none (a replica that only serves reads).
  TRIAGE_WORKFLOWS: z.enum(["embedded", "worker", "temporal", "off"]).default("embedded"),
});

const crypto = z.object({
  // 32-byte key-encryption key (base64) for envelope encryption of BYOK keys and Bridge tokens.
  TRIAGE_MASTER_KEY: z
    .string()
    .min(
      1,
      "TRIAGE_MASTER_KEY is required (32 random bytes, base64). Generate: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"",
    )
    .refine(
      (v) => Buffer.from(v, "base64").length === 32,
      "TRIAGE_MASTER_KEY must decode to exactly 32 bytes",
    ),
  // Ed25519 seed (base64, 32 bytes) that signs Merkle roots of the audit log.
  TRIAGE_SIGNING_SEED: z
    .string()
    .min(1, "TRIAGE_SIGNING_SEED is required (32 random bytes, base64)")
    .refine(
      (v) => Buffer.from(v, "base64").length === 32,
      "TRIAGE_SIGNING_SEED must decode to exactly 32 bytes",
    ),
});

const vault = z.object({
  // Sigstore Rekor (P9): off until you turn it on. Then each day's signed audit anchor is also
  // recorded in that public log.
  REKOR_URL: z.url().default("https://rekor.sigstore.dev"),
  TRIAGE_REKOR_ENABLED: z.enum(["true", "false"]).default("false"),
  // The log's public key (PEM, or its base64) to check its signed checkpoints; unset, they show as
  // unchecked.
  TRIAGE_REKOR_PUBLIC_KEY: optionalSecret,
  // Public keys of earlier signing seeds (base64, comma-separated): anchors signed before a rotation
  // still verify.
  TRIAGE_TRUSTED_KEYS: optionalSecret,
});

const providers = z.object({
  // All optional: with none set, the deterministic gate still decides and explanations are templated.
  NVIDIA_API_KEY: optionalSecret,
  GROQ_API_KEY: optionalSecret,
  OPENROUTER_API_KEY: optionalSecret,
  ZAI_API_KEY: optionalSecret,
  OLLAMA_BASE: optionalSecret,
  OLLAMA_API_KEY: optionalSecret,
  LITELLM_URL: optionalSecret,
  LITELLM_KEY: optionalSecret,
  TRIAGE_AI_MODE: z.enum(["auto", "offline", "replay", "record"]).default("auto"),
  TRIAGE_MODELS_FILE: z.string().default("infra/gateway/roles.yaml"),
  // The landscape every workspace reads until it connects its own systems: the Kestrel sample alone
  // (demo), with the replayed open-source history of data/catalog (real), or real when it was built.
  TRIAGE_LANDSCAPE: z.enum(["auto", "demo", "real"]).default("auto"),
});

const cache = z.object({
  // Pub/sub for workspace events across API replicas; unset, one process fans them out in memory.
  VALKEY_URL: optionalSecret,
});

export const appEnvSchemas = {
  api: base.extend({
    ...database.shape,
    ...temporal.shape,
    ...crypto.shape,
    ...vault.shape,
    ...providers.shape,
    ...cache.shape,
    API_PORT: port(8040),
    ML_URL: z.url().default("http://localhost:8042"),
    // Proxies in front of the API that append to X-Forwarded-For (the web app's rewrite is one, an
    // ingress another). Rate limits key on the address the outermost of them saw; 0 trusts no header.
    TRIAGE_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
    AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
    // Sign-in with GitHub or Google appears once both halves of a pair are set (Better Auth runs in the API).
    GITHUB_CLIENT_ID: optionalSecret,
    GITHUB_CLIENT_SECRET: optionalSecret,
    GOOGLE_CLIENT_ID: optionalSecret,
    GOOGLE_CLIENT_SECRET: optionalSecret,
    GITHUB_APP_ID: optionalSecret,
    GITHUB_APP_PRIVATE_KEY: optionalSecret,
    GITHUB_WEBHOOK_SECRET: optionalSecret,
    SLACK_SIGNING_SECRET: optionalSecret,
    SLACK_BOT_TOKEN: optionalSecret,
    // With workflows embedded, the API sends the approval emails.
    SMTP_URL: optionalSecret,
  }),
  worker: base.extend({
    ...database.shape,
    ...temporal.shape,
    ...crypto.shape,
    ...vault.shape,
    ...providers.shape,
    ...cache.shape,
    ML_URL: z.url().default("http://localhost:8042"),
    // The release activities sign approval links and send approval requests.
    AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
    SLACK_BOT_TOKEN: optionalSecret,
    SMTP_URL: optionalSecret,
  }),
  web: base.extend({
    ...database.shape,
    ...temporal.shape,
    ...crypto.shape,
    ...providers.shape,
    ...cache.shape,
    WEB_PORT: port(3040),
    AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
    GITHUB_CLIENT_ID: optionalSecret,
    GITHUB_CLIENT_SECRET: optionalSecret,
    GOOGLE_CLIENT_ID: optionalSecret,
    GOOGLE_CLIENT_SECRET: optionalSecret,
  }),
  mcp: base.extend({
    MCP_PORT: port(8041),
  }),
  cli: base.extend({
    TRIAGE_TOKEN: optionalSecret,
  }),
  bridge: base.extend({
    BRIDGE_TOKEN: z.string().min(1, "BRIDGE_TOKEN is required (an agent token from Settings → Bridge)"),
    SAP_ADT_URL: z.url(),
    SAP_USER: z.string().min(1),
    SAP_PASSWORD: z.string().min(1),
    SAP_CLIENT: z.string().default("001"),
  }),
  evals: base.extend({
    ...providers.shape,
    DATABASE_URL: optionalSecret,
  }),
} as const;

export type AppName = keyof typeof appEnvSchemas;
export type AppEnv<K extends AppName> = z.infer<(typeof appEnvSchemas)[K]>;

export class EnvError extends Error {
  constructor(
    readonly app: string,
    readonly problems: string[],
  ) {
    super(`Invalid environment for ${app}:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "EnvError";
  }
}

/** Load `.env` from the repo root (if present) without overriding variables that are already set. */
export function loadDotEnv(startDir = process.cwd()): string | undefined {
  let dir = resolve(startDir);
  for (let i = 0; i < 6; i++) {
    const candidate = resolve(dir, ".env");
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return candidate;
    }
    const parent = resolve(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

export function loadEnv<K extends AppName>(app: K, source: NodeJS.ProcessEnv = process.env): AppEnv<K> {
  const schema = appEnvSchemas[app] as unknown as z.ZodType<AppEnv<K>>;
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new EnvError(app, problems);
  }
  return parsed.data;
}

/** Names of model-provider keys that are present, for logs and the usage page. Never returns values. */
export function presentProviderKeys(env: Partial<z.infer<typeof providers>>): string[] {
  return (
    [
      "NVIDIA_API_KEY",
      "GROQ_API_KEY",
      "OPENROUTER_API_KEY",
      "ZAI_API_KEY",
      "OLLAMA_BASE",
      "LITELLM_URL",
    ] as const
  ).filter((k) => Boolean(env[k]));
}
