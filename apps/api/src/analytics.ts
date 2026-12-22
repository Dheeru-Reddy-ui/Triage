import { createRoute, z } from "@hono/zod-openapi";
import { compareLandscape, executiveReport } from "@triage/core";
import { type Db, schema, withWorkspace } from "@triage/db";
import {
  kestrelRetrofit,
  permissionsOf,
  requirePermission,
  ServiceError,
  type smtpMailer,
} from "@triage/services";
import { and, asc, desc, eq, gte, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { LandscapeSource } from "./landscape";
import { type App, type Platform, principalOf } from "./platform";
import { json } from "./responses";

const { deployments: d, driftScans: scans, digestSubscriptions: subs, users, members, workspaces } = schema;
const metrics = z.object({
  changes: z.number(),
  deployments: z.number(),
  perWeek: z.number(),
  medianHours: z.number().nullable(),
  failed: z.number(),
  failureRate: z.number().nullable(),
  recovered: z.number(),
  restoreHours: z.number().nullable(),
});
const reportSchema = z.object({
  from: z.string(),
  to: z.string(),
  days: z.number(),
  total: metrics,
  rows: z.array(metrics.extend({ system: z.string(), team: z.string().nullable() })),
  calendar: z.record(
    z.string(),
    z.array(z.object({ date: z.string(), changes: z.number(), failed: z.number() })),
  ),
  digest: z.object({ enabled: z.boolean(), reason: z.string().nullable(), canVerify: z.boolean() }),
});
const comparisonSchema = z.object({
  left: z.string(),
  right: z.string(),
  axis: z.string(),
  changed: z.number(),
  onlyLeft: z.number(),
  onlyRight: z.number(),
  customizing: z.number(),
  total: z.number(),
  examples: z.array(z.string()),
});
const historySchema = z.object({
  history: z.array(z.object({ at: z.string(), comparisons: z.array(comparisonSchema) })),
});
const DAY = 86400000,
  HOUR = 3600000;
type Comparisons = ReturnType<typeof compareLandscape>;
type Mail = ReturnType<typeof smtpMailer>;
const subscription = (workspaceId: string, userId: string) =>
  and(eq(subs.workspaceId, workspaceId), eq(subs.userId, userId));

async function report(db: Db, land: LandscapeSource, workspaceId: string, end: Date, days: number) {
  const events = await withWorkspace(db, workspaceId, (tx) =>
    tx
      .select({
        ref: d.ref,
        system: d.system,
        kind: d.kind,
        status: d.status,
        rc: d.rc,
        deployedAt: d.deployedAt,
        rolledBackAt: d.rolledBackAt,
      })
      .from(d)
      .where(
        and(
          eq(d.workspaceId, workspaceId),
          gte(d.deployedAt, new Date(+end - days * DAY)),
          lt(d.deployedAt, end),
        ),
      ),
  );
  return executiveReport(land.index().landscape, events, end, days);
}

export async function scanWorkspace(db: Db, land: LandscapeSource, workspaceId: string, now: Date) {
  const hour = new Date(Math.floor(+now / HOUR) * HOUR);
  const latest = () =>
    withWorkspace(db, workspaceId, (tx) =>
      tx
        .select({ at: scans.scannedAt, comparisons: scans.comparisons })
        .from(scans)
        .where(eq(scans.workspaceId, workspaceId))
        .orderBy(desc(scans.hour))
        .limit(2),
    );
  let history = await latest();
  if (!history[0] || history[0].at < hour) {
    // Index metadata is enough. Preparing ABAP source would unnecessarily load every Git revision.
    const events = await withWorkspace(db, workspaceId, (tx) =>
      tx
        .select({
          ref: d.ref,
          system: d.system,
          kind: d.kind,
          status: d.status,
          rc: d.rc,
          deployedAt: d.deployedAt,
          rolledBackAt: d.rolledBackAt,
        })
        .from(d)
        .where(
          and(
            eq(d.workspaceId, workspaceId),
            eq(d.kind, "transport"),
            eq(d.status, "deployed"),
            lt(d.deployedAt, now),
          ),
        )
        .orderBy(asc(d.deployedAt), asc(d.createdAt), asc(d.id)),
    );
    const idx = land.index();
    let comparisons: Comparisons;
    // P12's sample project forks separately from the published transport route.
    // Compare its accepted revisions with maintenance QA, where retrofit candidates arrive.
    if (
      idx.systems.get("K4P")?.role === "PRD" &&
      idx.systems.has("K4Q") &&
      !idx.systems.has("K5D") &&
      !idx.landscape.systems.some((s) => s.line === "N+1")
    ) {
      const line = kestrelRetrofit(idx);
      const t = schema.retrofitItems;
      const accepted = await withWorkspace(db, workspaceId, (tx) =>
        tx
          .select({ object: t.object, change: t.change, exact: sql<boolean>`${t.source} = ${t.maintenance}` })
          .from(t)
          .where(and(eq(t.workspaceId, workspaceId), eq(t.target, line.target), ne(t.method, "superseded")))
          .orderBy(asc(t.mergedAt), asc(t.id)),
      );
      const revisions = new Map<string, number | "merged">();
      for (const row of accepted) {
        const item = line.idx.transports.get(row.change)?.items.find((i) => i.key === row.object);
        if (!item) continue; // Customizing isn't an object revision.
        const version = item.v;
        revisions.set(row.object, row.exact && version !== undefined ? version : "merged");
      }
      const project = compareLandscape(line.idx, events, {
        maintenance: "K4Q",
        target: line.target,
        revisions,
      });
      comparisons = [...compareLandscape(idx, events), ...project.filter((p) => p.right === line.target)];
    } else comparisons = compareLandscape(idx, events);
    await withWorkspace(db, workspaceId, async (tx) => {
      await tx.insert(scans).values({ workspaceId, hour, scannedAt: now, comparisons }).onConflictDoNothing();
      await tx
        .delete(scans)
        .where(and(eq(scans.workspaceId, workspaceId), lt(scans.hour, new Date(+hour - 30 * DAY))));
    });
    history = await latest();
  }
  return history.map((h) => ({
    at: h.at.toISOString(),
    comparisons: z.array(comparisonSchema).parse(h.comparisons),
  }));
}
function digest(name: string, r: ReturnType<typeof executiveReport>, comparisons: Comparisons) {
  const lines = [
    "TRiage weekly delivery · " + name,
    r.from.slice(0, 10) + " to " + r.to.slice(0, 10) + " (exclusive, UTC)",
    "",
  ];
  for (const row of r.rows.filter((row) => row.team === null)) {
    lines.push(
      row.system +
        " · " +
        row.deployments +
        " deployments · " +
        row.changes +
        " changes · median lead " +
        (row.medianHours === null ? "—" : row.medianHours + " h") +
        " · failure rate " +
        (row.failureRate === null ? "—" : (100 * row.failureRate).toFixed(1) + "%") +
        " · mean recovery " +
        (row.restoreHours === null ? "—" : row.restoreHours + " h"),
    );
  }
  lines.push(
    "",
    "Latest drift scan",
    ...comparisons.map((x) => x.left + " vs " + x.right + " · " + x.total + " differences"),
    "",
    "Recovery uses completed rollback or retry. Manage weekly email on your TRiage dashboard.",
  );
  const text = lines.join("\n");
  return {
    subject: "TRiage weekly delivery · " + r.from.slice(0, 10),
    text,
    html: "<pre>" + text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</pre>",
  };
}

/** A durable lease keeps concurrent API replicas from sending the same issue.
 * SMTP delivery can be repeated after a crash between acceptance and acknowledgement. */
export async function runAnalytics(
  db: Db,
  land: LandscapeSource,
  workspaceId: string,
  now: Date,
  mail?: Mail,
) {
  const history = await scanWorkspace(db, land, workspaceId, now);
  if (!mail) return 0;
  const end = new Date(Math.floor(+now / DAY) * DAY - ((now.getUTCDay() + 6) % 7) * DAY);
  const candidates = await withWorkspace(db, workspaceId, (tx) =>
    tx
      .select({ userId: subs.userId })
      .from(subs)
      .where(
        and(
          eq(subs.workspaceId, workspaceId),
          lt(subs.subscribedAt, end),
          or(isNull(subs.sentThrough), lt(subs.sentThrough, end)),
          or(isNull(subs.leaseUntil), lt(subs.leaseUntil, now)),
          or(isNull(subs.attemptWeek), lt(subs.attemptWeek, end), lt(subs.attempts, 5)),
        ),
      ),
  );
  if (!candidates.length) return 0;
  const r = await report(db, land, workspaceId, end, 7);
  let failures = 0;
  for (const { userId } of candidates) {
    const leaseUntil = new Date(+now + 30 * 60000);
    const recipient = await withWorkspace(db, workspaceId, async (tx) => {
      const [u] = await tx
        .select({ email: users.email, role: members.role, name: workspaces.name })
        .from(workspaces)
        .innerJoin(members, eq(workspaces.organizationId, members.organizationId))
        .innerJoin(users, eq(users.id, members.userId))
        .where(
          and(
            eq(workspaces.id, workspaceId),
            eq(workspaces.demo, false),
            eq(users.id, userId),
            eq(users.emailVerified, true),
          ),
        );
      if (!u || !permissionsOf(u.role).has("changes:read") || !z.email().safeParse(u.email).success) return;
      const claimed = await tx
        .update(subs)
        .set({
          leaseUntil,
          attemptWeek: end,
          attempts: sql`case when ${subs.attemptWeek} = ${end.toISOString()}::timestamptz then ${subs.attempts}+1 else 1 end`,
        })
        .where(
          and(
            subscription(workspaceId, userId),
            lt(subs.subscribedAt, end),
            or(isNull(subs.sentThrough), lt(subs.sentThrough, end)),
            or(isNull(subs.leaseUntil), lt(subs.leaseUntil, now)),
            or(isNull(subs.attemptWeek), lt(subs.attemptWeek, end), lt(subs.attempts, 5)),
          ),
        )
        .returning({ id: subs.userId });
      return claimed.length ? u : undefined;
    });
    if (!recipient) continue;
    try {
      await mail({ to: [recipient.email], ...digest(recipient.name, r, history[0]?.comparisons ?? []) });
      await withWorkspace(db, workspaceId, (tx) =>
        tx
          .update(subs)
          .set({ sentThrough: end, leaseUntil: null })
          .where(and(subscription(workspaceId, userId), eq(subs.leaseUntil, leaseUntil))),
      );
    } catch {
      failures++;
    }
  }
  return failures;
}

export function mountAnalytics(app: App, p: Platform, land: LandscapeSource) {
  const now = () => p.now?.() ?? new Date();
  const tags = ["analytics"];
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/analytics",
      tags,
      summary: "Executive delivery report and UTC change calendar",
      request: { query: z.object({ days: z.coerce.number().int().min(7).max(365).default(90) }) },
      responses: { 200: json(reportSchema) },
    }),
    async (c) => {
      const viewer = principalOf(c);
      requirePermission(viewer, "changes:read");
      const ws = viewer.workspace.id;
      const user = viewer.kind === "user" ? viewer.user.id : null;
      const prefs = user
        ? await withWorkspace(p.db, ws, (tx) =>
            tx
              .select({ verified: users.emailVerified, subscribed: subs.userId })
              .from(users)
              .leftJoin(subs, subscription(ws, user))
              .where(eq(users.id, user)),
          )
        : [];
      const reason =
        !user || viewer.workspace.demo
          ? "Requires a signed-in, non-demo workspace."
          : !p.env?.SMTP_URL
            ? "Email delivery is disabled on this server."
            : !prefs[0]?.verified
              ? "Requires a verified email address."
              : null;
      c.header("Cache-Control", "private, no-store");
      return c.json(
        {
          ...(await report(p.db, land, ws, now(), c.req.valid("query").days)),
          digest: {
            enabled: !!prefs[0]?.subscribed,
            reason,
            canVerify: !!user && !viewer.workspace.demo && !!p.env?.SMTP_URL && !prefs[0]?.verified,
          },
        },
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/analytics/drift",
      tags,
      summary: "Latest two hourly landscape scans",
      responses: { 200: json(historySchema) },
    }),
    async (c) => {
      const viewer = principalOf(c);
      requirePermission(viewer, "changes:read");
      return c.json({ history: await scanWorkspace(p.db, land, viewer.workspace.id, now()) }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path: "/v1/analytics/digest",
      tags,
      summary: "Manage my weekly email subscription",
      request: { body: { required: true, ...json(z.object({ enabled: z.boolean() }).strict()) } },
      responses: { 200: json(z.object({ enabled: z.boolean() })) },
    }),
    async (c) => {
      const viewer = principalOf(c);
      requirePermission(viewer, "changes:read");
      if (viewer.kind !== "user" || viewer.workspace.demo)
        throw new ServiceError(403, "Requires a personal session outside the demo");
      const workspaceId = viewer.workspace.id,
        userId = viewer.user.id;
      const { enabled } = c.req.valid("json");
      await withWorkspace(p.db, workspaceId, async (tx) => {
        if (!enabled) {
          await tx.delete(subs).where(subscription(workspaceId, userId));
          return;
        }
        if (!p.env?.SMTP_URL) throw new ServiceError(503, "Email delivery is disabled");
        const [user] = await tx
          .select({ verified: users.emailVerified })
          .from(users)
          .where(eq(users.id, userId));
        if (!user?.verified) throw new ServiceError(403, "Verify your email address first");
        await tx.insert(subs).values({ workspaceId, userId, subscribedAt: now() }).onConflictDoNothing();
      });
      return c.json({ enabled }, 200);
    },
  );
}
