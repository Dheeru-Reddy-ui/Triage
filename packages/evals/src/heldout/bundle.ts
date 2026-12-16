import { createHash } from "node:crypto";
import type { SourceToCheck } from "../abap/parse-check";
import { loadDocuments, parseYamlDocuments, type ResolvedScenario } from "../scenario/load";
import { GATE_CHECKS } from "../scenario/schema";
import { type SetSummary, summarize } from "../scenario/summary";

/**
 * The held-out set (H) as one bundle: every plain YAML file, in name order, with its hash.
 * The bundle's JSON is what gets encrypted; its SHA-256 is the plaintext hash in SEAL.json.
 */

export const BUNDLE_FORMAT = "triage-heldout-bundle/1";
export const SEAL_FORMAT = "triage-heldout-seal/1";

export interface BundleFile {
  name: string;
  sha256: string;
  content: string;
}

export interface Bundle {
  format: typeof BUNDLE_FORMAT;
  files: BundleFile[];
}

export interface SealRecord {
  format: typeof SEAL_FORMAT;
  set: "H";
  policy: string;
  sealedAt: string;
  cipher: string;
  recipient: string;
  ciphertext: { file: string; sha256: string; bytes: number };
  plaintext: { sha256: string; bytes: number };
  files: Array<{ name: string; sha256: string; documents: number }>;
  summary: SetSummary;
  parseCheck: { sources: number; problems: number };
  limitations: string[];
}

export const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

export function makeBundle(files: Array<{ name: string; content: string }>): {
  bundle: Bundle;
  bytes: Uint8Array;
} {
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
  const bundle: Bundle = {
    format: BUNDLE_FORMAT,
    files: sorted.map((f) => ({ name: f.name, sha256: sha256(f.content), content: f.content })),
  };
  return { bundle, bytes: new TextEncoder().encode(JSON.stringify(bundle)) };
}

export function readBundle(bytes: Uint8Array): Bundle {
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Bundle;
  if (parsed.format !== BUNDLE_FORMAT) throw new Error(`unknown bundle format ${String(parsed.format)}`);
  for (const f of parsed.files) {
    if (sha256(f.content) !== f.sha256) throw new Error(`bundle file ${f.name} fails its hash`);
  }
  return parsed;
}

export function loadBundle(bundle: Bundle): {
  scenarios: ResolvedScenario[];
  documentsPerFile: Map<string, number>;
} {
  const documentsPerFile = new Map<string, number>();
  const raws = bundle.files.flatMap((f) => {
    const docs = parseYamlDocuments(f.content, f.name);
    documentsPerFile.set(f.name, docs.length);
    return docs;
  });
  return { scenarios: loadDocuments(raws).scenarios, documentsPerFile };
}

export interface HeldoutCheck {
  errors: string[];
  warnings: string[];
}

/**
 * Structural rules for H on top of schema and integrity checks:
 * ids H-001..H-n without gaps, held-out origin, gate module, policy-v1 checks only, findings that
 * agree with the decision, and the case's class among its expected findings.
 */
export function checkHeldout(scenarios: ResolvedScenario[], expectedCount?: number): HeldoutCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const classes = new Set<string>([...GATE_CHECKS, "clean"]);
  const gate = new Set<string>(GATE_CHECKS);

  const ids = scenarios.map((s) => s.id).sort();
  const n = expectedCount ?? ids.length;
  if (ids.length !== n) errors.push(`expected ${n} scenarios, found ${ids.length}`);
  ids.forEach((id, i) => {
    const want = `H-${String(i + 1).padStart(3, "0")}`;
    if (id !== want)
      errors.push(
        `ids must run H-001..H-${String(n).padStart(3, "0")} without gaps: found ${id} where ${want} belongs`,
      );
  });

  for (const s of scenarios) {
    const where = s.id;
    if (s.origin !== "heldout") errors.push(`${where}: origin must be heldout`);
    if (s.module !== "gate") errors.push(`${where}: H holds gate scenarios only`);
    if (!s.class || !classes.has(s.class)) errors.push(`${where}: class must be a gate check or "clean"`);
    for (const f of [...s.expected.findings, ...s.expected.forbid]) {
      for (const c of f.check === undefined ? [] : [f.check].flat())
        if (!gate.has(c)) errors.push(`${where}: ${c} is not a policy-v1 gate check`);
    }
    const role = s.landscape.systems.find((x) => x.sid === s.review.target)?.role;
    if (role !== "PRD" && role !== "QAS") errors.push(`${where}: target must be a PRD or QAS system`);

    const { decision, findings, forbid } = s.expected;
    if (decision === "PASS" && findings.length > 0)
      errors.push(`${where}: a PASS case lists required findings`);
    if (decision !== "PASS" && findings.length === 0)
      errors.push(`${where}: a ${decision} case needs at least one finding`);
    if (decision === "WARN" && findings.some((f) => f.severity === "BLOCK")) {
      errors.push(`${where}: a WARN case requires a BLOCK finding`);
    }
    if (decision !== "PASS" && s.class !== "clean" && !findings.some((f) => f.check === s.class)) {
      errors.push(`${where}: none of the required findings is of its class ${s.class}`);
    }
    if (decision === "PASS" && s.class !== "clean" && !forbid.some((f) => f.check === s.class)) {
      warnings.push(`${where}: PASS control of class ${s.class} doesn't forbid that check`);
    }
    if (decision !== "PASS" && s.class === "clean") errors.push(`${where}: a clean case must PASS`);
  }
  return { errors, warnings };
}

/** Every ABAP source an H scenario adds or changes, for the parse-only sanity check. */
export function sourcesOf(scenarios: ResolvedScenario[]): SourceToCheck[] {
  const out: SourceToCheck[] = [];
  const seen = new Set<string>();
  for (const s of scenarios) {
    for (const o of s.landscape.objects) {
      for (const v of o.versions) {
        if (v.source === undefined) continue;
        const id = `${o.key}\u0000${v.source}`;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ label: `${s.id} ${o.key} v${v.v}`, key: o.key, source: v.source });
      }
    }
  }
  return out;
}

export const LIMITATIONS = [
  "The same builder (Claude, an AI model, in one working session) wrote H and then writes the engine. " +
    "Sealing stops anyone from re-reading or tuning against H's exact content from now on; it can't remove what " +
    "the author already knows about the case designs. Read H's results as a check against labels fixed before any " +
    "engine code existed, not as an independent blind test. The live set (L) and third-party cases are the blind tests.",
  "H was written from general SAP transport-management knowledge for a fictional company (Orrin Foods); no external " +
    "source was recorded per case.",
  "Deleting the plaintext is best effort (overwrite, then unlink). SSD wear levelling, file history, backups and the " +
    "authoring session's own transcript can keep copies.",
  "Labels follow docs/gate-policy.md v1. Where the policy is a judgment call, H records that judgment; it is not a claim " +
    "about how every SAP team would rule.",
];

export function summaryOf(scenarios: ResolvedScenario[]): SetSummary {
  return summarize(scenarios);
}
