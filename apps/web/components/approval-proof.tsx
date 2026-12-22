"use client";

/**
 * What an approval carries besides yes or no (plan P9): test evidence, and a passkey signature over
 * the release's manifest. The release policy says which stages need which; the API checks both.
 */
import {
  type AuthenticationResponseJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
} from "@simplewebauthn/browser";
import { Fingerprint } from "lucide-react";
import { authClient, must } from "@/lib/auth-client";
import { ApiError, api } from "@/lib/client-api";
import type { ApprovalEvidence, ApprovalNeeds } from "@/lib/types";

/**
 * The browser closed the passkey prompt without a signature: the person cancelled, or none of their
 * passkeys is on this device (they may have registered one on another).
 */
export class PasskeyPromptClosed extends Error {
  constructor() {
    super(
      "The passkey prompt closed before it signed. Try again, or add a passkey on this device if yours is on another.",
    );
    this.name = "PasskeyPromptClosed";
  }
}

/** The browser's passkey ceremony over the manifest: the API's options, the person's passkey. */
export async function signManifest(optionsPath: string, body?: unknown): Promise<AuthenticationResponseJSON> {
  const { options } = await api<{ options: PublicKeyCredentialRequestOptionsJSON }>(optionsPath, {
    method: "POST",
    ...(body === undefined ? {} : { body }),
  });
  try {
    return await startAuthentication({ optionsJSON: options });
  } catch (e) {
    if (e instanceof Error && e.name === "NotAllowedError") throw new PasskeyPromptClosed();
    throw new Error(`Your passkey didn't sign: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Registers a passkey for the signed-in person (Better Auth's ceremony). */
export async function addPasskey() {
  await must(authClient.passkey.addPasskey({ name: "TRiage approvals" }));
}

export interface Problem {
  message: string;
  /** The policy's reasons, when it refused. */
  findings?: string[] | undefined;
  /** The person has no passkey to sign with here: none yet, or none on this device. */
  noPasskey?: boolean | undefined;
}

export function problemOf(e: unknown, fallback = "Your decision wasn't recorded."): Problem {
  if (e instanceof ApiError && e.code === "no_passkey") return { message: e.message, noPasskey: true };
  if (e instanceof PasskeyPromptClosed) return { message: e.message, noPasskey: true };
  if (e instanceof ApiError && e.code === "policy_denied") {
    const deny = (e.details?.deny ?? []) as Array<{ message?: string }>;
    return {
      message: "The release policy refused this approval:",
      findings: deny.map((f) => f.message ?? "").filter(Boolean),
    };
  }
  return { message: e instanceof Error ? e.message : fallback };
}

const RESULTS = new Set(["passed", "failed", "skipped"]);

/** A link, and test runs one per line ("ZCL_SD_PRICING_TEST passed"). */
export function evidenceOf(link: string, runs: string): { evidence?: ApprovalEvidence; error?: string } {
  const out: ApprovalEvidence = {};
  const l = link.trim();
  if (l) {
    if (!/^https?:\/\/\S+$/i.test(l)) return { error: "The evidence link starts with https:// or http://." };
    out.link = l;
  }
  const lines = runs
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  if (lines.length > 200) return { error: "Up to 200 test runs." };
  const parsed: NonNullable<ApprovalEvidence["runs"]> = [];
  for (const [i, line] of lines.entries()) {
    const m = /^(.+?)\s+(\S+)$/.exec(line);
    const result = m?.[2]?.toLowerCase();
    if (!m?.[1] || !result || !RESULTS.has(result))
      return { error: `Line ${i + 1} of the test runs: a test's name, then passed, failed or skipped.` };
    parsed.push({ test: m[1], result: result as "passed" | "failed" | "skipped" });
  }
  if (parsed.length) out.runs = parsed;
  return out.link || out.runs ? { evidence: out } : {};
}

/** The policy's asks for this stage, in words. */
export function NeedsNote({ needs, role }: { needs: ApprovalNeeds | undefined; role: string }) {
  if (!needs || (!needs.signature && !needs.evidence)) return null;
  return (
    <ul className="flex flex-col gap-1 text-xs text-ink-muted">
      {needs.signature ? (
        <li className="flex items-start gap-1.5">
          <Fingerprint aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span>
            {needs.signature === "required" ? `${role} approvals are signed` : "The policy asks you to sign"}{" "}
            with your passkey: it signs the manifest hash, so your approval covers exactly these items.
          </span>
        </li>
      ) : null}
      {needs.evidence ? (
        <li>
          {needs.evidence === "required"
            ? `${role} approvals attach test evidence: a link to the run, or the tests and their results.`
            : "The policy asks for test evidence: a link to the run, or the tests and their results."}
        </li>
      ) : null}
    </ul>
  );
}

/** The evidence inputs, for a stage whose approvals attach it. */
export function EvidenceFields({
  revision,
  id,
  link,
  runs,
  onLink,
  onRuns,
}: {
  id: string;
  link: string;
  runs: string;
  onLink: (v: string) => void;
  onRuns: (v: string) => void;
  revision?: number | undefined;
}) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-xs font-medium">Test evidence</legend>
      <label htmlFor={`${id}-link`} className="text-xs text-ink-muted">
        Link to the test run
      </label>
      <input
        id={`${id}-link`}
        type="url"
        inputMode="url"
        value={link}
        onChange={(e) => onLink(e.target.value)}
        placeholder="https://"
        maxLength={500}
        className="rounded-md border border-control-border bg-surface px-2 py-1.5 text-sm"
      />
      {revision ? (
        <p className="text-xs">
          Approval will attach report {revision}.{" "}
          <a className="underline" href="#release-tests">
            Review results
          </a>
        </p>
      ) : (
        <>
          <label htmlFor={`${id}-runs`} className="text-xs text-ink-muted">
            Enter each test ID followed by passed, failed or skipped
          </label>
          <textarea
            id={`${id}-runs`}
            value={runs}
            onChange={(e) => onRuns(e.target.value)}
            rows={2}
            placeholder="ZCL_SD_PRICING_TEST passed"
            className="rounded-md border border-control-border bg-surface px-2 py-1.5 font-mono text-xs"
          />
        </>
      )}
    </fieldset>
  );
}

/** A refusal, with the policy's reasons when it gave them. */
export function ProblemNote({ problem }: { problem: Problem | undefined }) {
  if (!problem) return null;
  return (
    <div role="alert" className="rounded-md bg-block-soft px-3 py-2 text-sm text-block">
      <p>{problem.message}</p>
      {problem.findings?.length ? (
        <ul className="mt-1 list-disc pl-5">
          {problem.findings.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
