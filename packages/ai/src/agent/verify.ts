import { wrapUntrusted } from "../guard";
import type { DataMode } from "../modes";
import type { AiRouter, TraceEvent } from "../router";
import type { AiFindingT, VerificationT } from "../schemas";
import type { EvidenceLog } from "./evidence";

/**
 * Cross-lab verification (plan D.6 point 5). When the AI proposes a BLOCK the rules did not raise, a
 * model from another lab checks each BLOCK claim against the lines it cites. The block counts only
 * if every check agrees; a verifier that cannot be reached counts as disagreeing, so the result is
 * WARN and a human looks.
 */

export interface ClaimCheck {
  claim: string;
  category: string;
  citations: string[];
  agrees: boolean;
  reason: string;
  provider?: string | undefined;
  model?: string | undefined;
  lab?: string | undefined;
  cached?: boolean | undefined;
}

export interface VerificationResult {
  agrees: boolean;
  checks: ClaimCheck[];
  /** Why no verifier answered, if none did. */
  unavailable?: string | undefined;
  routing: TraceEvent[];
}

export interface VerifyOptions {
  router: AiRouter;
  evidence: EvidenceLog;
  /** Labs that may not verify: the reviewer's. */
  excludeLabs: string[];
  /** At most this many claims are checked (default 3); the rest count as unchecked, so disagreeing. */
  maxClaims?: number | undefined;
  workspace?: string | undefined;
  mode: DataMode;
  cacheParts?: string[] | undefined;
  noCache?: boolean | undefined;
}

const LINE_CITE = /^([A-Z0-9]{4}):([A-Z0-9_/]+):(\d+)(?:-(\d+))?$/i;

/** The cited lines with two lines around them, or the cited tool result. */
export function evidenceText(citations: readonly string[], evidence: EvidenceLog): string {
  const parts: string[] = [];
  for (const c of citations) {
    if (c.startsWith("tool:")) {
      const rec = evidence.tools.find((t) => t.id === c.slice(5));
      if (rec) parts.push(`${c}:\n${rec.text.slice(0, 4000)}`);
      continue;
    }
    const m = LINE_CITE.exec(c);
    if (!m) continue;
    const key = `${(m[1] as string).toUpperCase()}:${(m[2] as string).toUpperCase()}`;
    const from = Number(m[3]);
    const to = m[4] ? Number(m[4]) : from;
    const lines: string[] = [];
    for (let n = Math.max(1, from - 2); n <= to + 2; n++) {
      const l = evidence.line(key, n);
      if (l !== undefined) lines.push(`${String(n).padStart(5)}${n >= from && n <= to ? " >" : "  "} ${l}`);
    }
    if (lines.length > 0) parts.push(wrapUntrusted(c, lines.join("\n")));
  }
  return parts.join("\n") || "(the cited evidence could not be found)";
}

export async function verifyClaims(
  claims: readonly AiFindingT[],
  opts: VerifyOptions,
): Promise<VerificationResult> {
  const max = opts.maxClaims ?? 3;
  const checks: ClaimCheck[] = [];
  const routing: TraceEvent[] = [];
  for (const f of claims.slice(0, max)) {
    const res = await opts.router.ask<VerificationT>({
      prompt: "verify",
      vars: {
        severity: f.severity,
        category: f.category,
        claim: wrapUntrusted("claim", f.message),
        citations: f.citations.join(", "),
        evidence: evidenceText(f.citations, opts.evidence),
      },
      excludeLabs: opts.excludeLabs,
      workspace: opts.workspace,
      mode: opts.mode,
      cacheParts: opts.cacheParts,
      noCache: opts.noCache,
    });
    routing.push(...res.trace);
    if (!res.ok)
      return {
        agrees: false,
        checks,
        unavailable: `no verifier from another lab could answer: ${res.reason}`,
        routing,
      };
    checks.push({
      claim: f.message,
      category: f.category,
      citations: f.citations,
      agrees: res.output.agrees,
      reason: res.output.reason,
      provider: res.provider,
      model: res.model,
      lab: res.lab,
      cached: res.cached,
    });
  }
  return {
    agrees: claims.length > 0 && claims.length <= max && checks.every((c) => c.agrees),
    checks,
    routing,
  };
}
