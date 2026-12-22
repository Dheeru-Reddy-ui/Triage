/**
 * The release manifest (plan P8, P9): what an approver approves. Canonical JSON (sorted keys, no
 * whitespace) so the same release always hashes the same; P9's passkey signs this hash.
 */
import { createHash } from "node:crypto";
import type { ItemKind, StageSpec } from "@triage/workflows/release";

export interface Manifest {
  tests?: Array<{ ref: string; id: string; kind: string; digest: string; path: string[] }>;
  release: string;
  name: string;
  kind: "normal" | "urgent";
  route: { test: string; production: string };
  items: Array<{ kind: ItemKind; ref: string; version: string | null }>;
  stages: string[];
}

export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

export function manifestOf(r: {
  tests?: Manifest["tests"];
  id: string;
  name: string;
  kind: "normal" | "urgent";
  route: { test: string; production: string };
  items: Array<{ kind: ItemKind; ref: string; version?: string | null | undefined }>;
  stages: StageSpec[];
}): Manifest {
  return {
    release: r.id,
    ...(r.tests ? { tests: r.tests } : {}),
    name: r.name,
    kind: r.kind,
    route: r.route,
    items: r.items.map((i) => ({ kind: i.kind, ref: i.ref, version: i.version ?? null })),
    stages: r.stages.map((s) => s.id),
  };
}

export const manifestHash = (m: Manifest): string =>
  createHash("sha256").update(canonicalJson(m)).digest("hex");
