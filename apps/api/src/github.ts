import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { App as GitHub } from "@octokit/app";
import { fileStem, objectType, sourceOf } from "@triage/core";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { LandscapeSource } from "./landscape";
import type { App, Platform } from "./platform";

const pull = z.object({
  action: z.enum(["opened", "synchronize", "reopened", "ready_for_review"]),
  number: z.int().positive(),
  repository: z.object({ full_name: z.string() }),
  installation: z.object({ id: z.int().positive() }),
  pull_request: z.object({ title: z.string(), head: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }) }),
});
interface Report {
  id: string;
  change: string;
  decision: string;
  rc: number;
  gate: { findings: { object?: string; line?: number; check: string; message: string; severity: string }[] };
}
export interface GhClient {
  files(): Promise<Array<{ filename: string; sha: string | null; status: string }>>;
  check(value: ReturnType<typeof checkBody>): Promise<void>;
  comment(text: string): Promise<void>;
}
export function checkBody(r: Report, sha: string, files: string[]) {
  const annotations = r.gate.findings
    .flatMap((f) => {
      if (!f.line || !f.object) return [];
      const [type, name] = f.object.toLowerCase().split(":");
      const suffix = name?.replaceAll("/", "#") + "." + type + ".abap";
      const path = files.find((file) => file.toLowerCase().split("/").at(-1) === suffix);
      if (!path) return [];
      return [
        {
          path,
          start_line: f.line,
          end_line: f.line,
          annotation_level:
            f.severity === "BLOCK"
              ? ("failure" as const)
              : f.severity === "WARN"
                ? ("warning" as const)
                : ("notice" as const),
          title: f.check,
          message: f.message.slice(0, 2000),
        },
      ];
    })
    .slice(0, 50);
  const summary =
    "Transport " +
    r.change +
    " · " +
    r.decision +
    " · predicted return code " +
    r.rc +
    " · " +
    r.gate.findings.length +
    " findings. Review " +
    r.id +
    ". This check covers the linked transport snapshot.";
  return {
    name: "TRiage transport review",
    head_sha: sha,
    external_id: r.id,
    status: "completed" as const,
    conclusion:
      r.decision === "BLOCK"
        ? ("failure" as const)
        : r.decision === "PASS"
          ? ("success" as const)
          : ("neutral" as const),
    output: { title: r.change + " · " + r.decision, summary, annotations },
  };
}
async function installation(
  env: Record<string, string | undefined>,
  event: z.infer<typeof pull>,
): Promise<GhClient> {
  const app = new GitHub({
    appId: env.GITHUB_APP_ID!,
    privateKey: env.GITHUB_APP_PRIVATE_KEY!.replaceAll("\\n", "\n"),
  });
  const client = await app.getInstallationOctokit(event.installation.id);
  const [owner, repo] = event.repository.full_name.split("/") as [string, string];
  const pr = event.number;
  return {
    async files() {
      const list: Array<{ filename: string; sha: string | null; status: string }> = [];
      for (let page = 1; page <= 30; page++) {
        const r = await client.request("GET /repos/{owner}/{repo}/pulls/{pull_number}/files", {
          owner,
          repo,
          pull_number: pr,
          per_page: 100,
          page,
        });
        list.push(...r.data);
        if (r.data.length < 100) break;
      }
      return list;
    },
    async check(body) {
      const existing = await client.request("GET /repos/{owner}/{repo}/commits/{ref}/check-runs", {
        owner,
        repo,
        ref: body.head_sha,
        check_name: body.name,
        app_id: Number(env.GITHUB_APP_ID),
      });
      if (!existing.data.check_runs.some((r) => r.external_id === body.external_id))
        await client.request("POST /repos/{owner}/{repo}/check-runs", { owner, repo, ...body });
    },
    async comment(body) {
      const comments = await client.request("GET /repos/{owner}/{repo}/issues/{issue_number}/comments", {
        owner,
        repo,
        issue_number: pr,
        per_page: 100,
      });
      if (
        !comments.data.some(
          (c) => c.body === body && c.performed_via_github_app?.id === Number(env.GITHUB_APP_ID),
        )
      )
        await client.request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
          owner,
          repo,
          issue_number: pr,
          body,
        });
    },
  };
}
// GitHub's PR file list includes the blob ID at the head commit. Compare the
// exact bytes before attributing source lines to a transport snapshot.
export function gitBlob(source: string) {
  return createHash("sha1")
    .update("blob " + Buffer.byteLength(source) + "\0")
    .update(source)
    .digest("hex");
}
export function mountGithub(app: App, p: Platform, land: LandscapeSource) {
  app.post("/hooks/github", bodyLimit({ maxSize: 1048576 }), async (c) => {
    const env = p.env ?? {};
    const secret = env.GITHUB_WEBHOOK_SECRET,
      token = env.GITHUB_TRIAGE_TOKEN,
      target = env.GITHUB_TRIAGE_TARGET;
    if (!secret || !token || !target) return c.json({ error: "GitHub App is not configured" }, 503);
    const raw = await c.req.text();
    const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(raw).digest("hex"));
    const signature = Buffer.from(c.req.header("x-hub-signature-256") ?? "");
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected))
      return c.json({ error: "Invalid signature" }, 401);
    if (c.req.header("x-github-event") !== "pull_request") return c.body(null, 204);
    const parsed = pull.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.body(null, 204);
    const e = parsed.data;
    if (
      e.repository.full_name !== env.GITHUB_REPOSITORY ||
      String(e.installation.id) !== env.GITHUB_INSTALLATION_ID
    )
      return c.json({ error: "Unknown repository installation" }, 403);
    const change = e.pull_request.title.match(/\b[A-Z0-9]{3}K\d{6}\b/)?.[0];
    if (!change) return c.json({ error: "Include the transport ID in the PR title" }, 400);
    try {
      const gh = await (p.github ?? installation)(env, e);
      await land.prepare(target);
      const idx = land.index();
      const snapshot = idx.transports.get(change);
      if (!snapshot) return c.json({ error: "Unknown transport" }, 404);
      const sources = new Map<string, string>();
      for (const item of snapshot.items) {
        const version = idx.version(item.key, item.v);
        const main = sourceOf(version);
        if (main !== undefined)
          sources.set(fileStem(item.key) + "." + objectType(item.key).toLowerCase() + ".abap", main);
        for (const [name, source] of Object.entries(version?.files ?? {}))
          sources.set(name.toLowerCase().split("/").at(-1)!, source);
      }
      const changed = (await gh.files()).filter((f) => /\.(abap|xml)$/i.test(f.filename));
      const files = changed
        .filter((f) => {
          const src = sources.get(f.filename.toLowerCase().split("/").at(-1)!);
          return (
            f.status !== "removed" &&
            src !== undefined &&
            [src, src.trimEnd() + "\n"].some((data) => gitBlob(data) === f.sha)
          );
        })
        .map((f) => f.filename);
      const mismatch = !files.length || files.length !== changed.length;
      const sha = e.pull_request.head.sha;
      const response = await app.request("/v1/reviews", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + token,
          "idempotency-key": "github-" + e.installation.id + "-" + e.number + "-" + sha + "-" + change,
        },
        body: JSON.stringify({ change, target }),
      });
      if (!response.ok) return c.json({ error: "Review refused" }, response.status === 409 ? 409 : 503);
      const result = (await response.json()) as Report;
      const check = checkBody(result, sha, files);
      if (mismatch) {
        check.conclusion = "failure";
        check.output.title = "Transport snapshot mismatch";
        check.output.summary +=
          " Some changed abapGit files could not be matched to the transport. Refresh the snapshot before merging.";
      }
      await gh.check(check);
      await gh.comment(check.output.summary);
      return c.json({ id: result.id, decision: result.decision });
    } catch {
      return c.json({ error: "GitHub delivery failed" }, 503);
    }
  });
}
export type Installation = typeof installation;
