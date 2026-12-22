import { Badge, StatusPill } from "@triage/ui";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AuthShell } from "@/components/auth-shell";
import { LocalTime } from "@/components/local-time";
import { Providers } from "@/components/providers";
import { roleName, stageTitle } from "@/lib/releases";
import { apiFetch, getMe } from "@/lib/server-api";
import type { ApprovalLinkView } from "@/lib/types";
import { ApproveForm, SwitchWorkspace } from "./approve-form";

export const metadata: Metadata = { title: "Approve a release · TRiage", robots: { index: false } };

/** The workspace a link names. Unverified here: the API checks the signature before it shows anything. */
function workspaceOf(token: string): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8")) as {
      w?: unknown;
    };
    return typeof claims.w === "string" ? claims.w : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Approve on a phone (I.4): the link in an approval request opens the release's summary and risk, and
 * its approver decides here. The link only finds the release: deciding still takes a signed-in
 * member with the stage's role. Where the release policy asks for it, the approver signs the
 * manifest's hash with their passkey and attaches test evidence (P9).
 */
export default async function ApprovePage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const me = await getMe();
  if (me === null || me?.user?.anonymous)
    redirect(`/sign-in?next=${encodeURIComponent(`/approve/${token}`)}`);
  if (!me) return <AuthShell title="TRiage can't be reached">Try the link again in a minute.</AuthShell>;
  const w = workspaceOf(token);
  if (w && me.workspace?.id !== w) {
    const member = me.workspaces?.find((x) => x.id === w);
    return (
      <AuthShell title="This approval is in another workspace">
        {member ? (
          <SwitchWorkspace id={w} name={member.name} />
        ) : (
          <p className="text-sm">You aren't a member of the workspace this link belongs to.</p>
        )}
      </AuthShell>
    );
  }
  const res = await apiFetch(`/v1/approval-links/${encodeURIComponent(token)}`).catch(() => undefined);
  if (!res?.ok) {
    const why = res ? ((await res.json().catch(() => ({}))) as { error?: string }).error : undefined;
    return (
      <AuthShell title={res?.status === 410 ? "This link has expired" : "This link doesn't open an approval"}>
        <div className="flex flex-col gap-3 text-sm">
          <p>{why ?? "TRiage couldn't read it."}</p>
          <Link href="/app/releases" className="font-medium text-accent-text hover:underline">
            Open your releases
          </Link>
        </div>
      </AuthShell>
    );
  }
  const v = (await res.json()) as ApprovalLinkView;
  const r = v.release;
  const role = roleName((v.stage.spec as { role?: string } | null)?.role);
  const reviews = (r.stages.find((s) => s.kind === "review")?.detail?.reviews ?? []) as Array<{
    transport: string;
    decision: "PASS" | "WARN" | "BLOCK";
  }>;
  const sims = r.stages.filter((s) => s.kind === "simulate" && typeof s.detail?.maxRc === "number");
  return (
    <AuthShell
      title={r.name}
      description={
        <>
          {stageTitle(v.stage)} · {r.route.test} → {r.route.production}
          {r.kind === "urgent" ? " · urgent fix" : ""}
        </>
      }
      footer={
        <Link href={`/app/releases/${r.id}`} className="hover:text-ink hover:underline">
          Open the whole release in TRiage
        </Link>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <section aria-labelledby="what" className="flex flex-col gap-1.5">
          <h2 id="what" className="text-xs font-semibold text-ink-subtle">
            What it deploys, in order
          </h2>
          <ul className="flex flex-col gap-1">
            {r.items.map((i) => {
              const review = reviews.find((x) => x.transport === i.ref);
              return (
                <li key={i.id} className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs">
                    {i.ref}
                    {i.version ? ` ${i.version}` : ""}
                  </span>
                  {review ? <StatusPill size="sm" decision={review.decision} /> : null}
                  <span className="min-w-0 flex-1 truncate text-xs text-ink-muted">{i.title}</span>
                </li>
              );
            })}
          </ul>
        </section>
        {sims.length > 0 ? (
          <p className="flex flex-wrap gap-2">
            {sims.map((s) => {
              const rc = s.detail?.maxRc as number;
              return (
                <Badge key={s.id} tone={rc >= 8 ? "block" : rc >= 4 ? "warn" : "pass"}>
                  {stageTitle(s)}: RC {rc}
                </Badge>
              );
            })}
          </p>
        ) : null}
        <p className="text-xs text-ink-muted">
          Asked of {role}
          {v.stage.request?.dueAt ? (
            <>
              , due <LocalTime iso={v.stage.request.dueAt} />
            </>
          ) : null}
          . Manifest <span className="font-mono">{r.manifestHash?.slice(0, 16)}…</span>
        </p>
        <Providers>
          <ApproveForm token={token} view={v} viewerRole={roleName(me.role)} />
        </Providers>
      </div>
    </AuthShell>
  );
}
