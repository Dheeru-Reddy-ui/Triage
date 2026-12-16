import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { repoRoot } from "./roles";

/**
 * Prompts live in packages/ai/prompts/*.md: YAML front-matter (id, role, schema, version,
 * temperature) and two sections, `# System` and `# User`, with {{name}} placeholders. The content
 * hash is stored on every review and is part of the cache key, so editing a prompt invalidates the
 * cached answers that used it.
 */

const Front = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  role: z.string(),
  schema: z.string(),
  version: z.int().positive(),
  temperature: z.number().min(0).max(2).default(0),
  maxTokens: z.int().positive().default(2048),
});

export interface Prompt {
  id: string;
  role: string;
  schema: string;
  version: number;
  temperature: number;
  maxTokens: number;
  system: string;
  user: string;
  /** sha256 of the file with normalized line endings. */
  hash: string;
  file: string;
}

export function parsePrompt(text: string, file = "<inline>"): Prompt {
  const normalized = text.replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized);
  if (!m) throw new Error(`${file}: missing front-matter`);
  const front = Front.parse(parse(m[1] as string));
  const body = m[2] as string;
  const sections = new Map<string, string>();
  const re = /^# (System|User)\s*$/gm;
  const heads = [...body.matchAll(re)];
  heads.forEach((h, i) => {
    const start = (h.index ?? 0) + h[0].length;
    const end = i + 1 < heads.length ? (heads[i + 1]?.index ?? body.length) : body.length;
    sections.set((h[1] as string).toLowerCase(), body.slice(start, end).trim());
  });
  const system = sections.get("system");
  const user = sections.get("user");
  if (!system || !user) throw new Error(`${file}: needs a "# System" and a "# User" section`);
  return {
    ...front,
    system,
    user,
    hash: createHash("sha256").update(normalized).digest("hex"),
    file,
  };
}

export class PromptRegistry {
  private readonly byId = new Map<string, Prompt>();

  constructor(prompts: Iterable<Prompt>) {
    for (const p of prompts) {
      if (this.byId.has(p.id)) throw new Error(`duplicate prompt id ${p.id}`);
      this.byId.set(p.id, p);
    }
  }

  static load(dir = join(repoRoot(), "packages", "ai", "prompts")): PromptRegistry {
    return new PromptRegistry(
      readdirSync(dir)
        .filter((f) => f.endsWith(".md"))
        .sort()
        .map((f) => parsePrompt(readFileSync(join(dir, f), "utf8"), f)),
    );
  }

  get(id: string): Prompt {
    const p = this.byId.get(id);
    if (!p) throw new Error(`unknown prompt ${id}`);
    return p;
  }

  list(): Prompt[] {
    return [...this.byId.values()];
  }
}

/** Fills {{name}} placeholders; a missing value is an error, not an empty string. */
export function render(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g, (_, name: string) => {
    const v = vars[name];
    if (v === undefined) throw new Error(`prompt variable ${name} is not set`);
    return v;
  });
}
