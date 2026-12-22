import { createHash, randomBytes, randomUUID } from "node:crypto";
import { upgradeWebSocket } from "@hono/node-server";
import { createRoute, z } from "@hono/zod-openapi";
import { review } from "@triage/ai";
import type { Landscape } from "@triage/core";
import { appendAudit, type Db, schema, type Tx, withWorkspace } from "@triage/db";
import { actorOf, requirePermission, ServiceError, saveReview } from "@triage/services";
import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import { WebSocketServer } from "ws";
import { devPackage, maxFrame, type Report, report, sid, transport } from "../../bridge/src/protocol";
import { type App, type Platform, principalOf } from "./platform";
import { json, ok } from "./responses";

export const bridgeSockets = () =>
  new WebSocketServer({ noServer: true, maxPayload: maxFrame, perMessageDeflate: false });
const { bridgeAgents: agents, bridgeRuns: runs, workspaces, orgPlans } = schema;
const hash = (input: string) => createHash("sha256").update(input).digest("hex");
const setup = z
  .strictObject({
    system: sid,
    package: devPackage,
    cases: z
      .array(z.strictObject({ transport, expected: z.enum(["PASS", "WARN", "BLOCK"]).optional() }))
      .min(1)
      .max(100),
  })
  .refine(
    (o) =>
      new Set(o.cases.map((c) => c.transport)).size === o.cases.length &&
      o.cases.every((c) => c.transport.startsWith(o.system)) &&
      [0, 20].includes(o.cases.filter((c) => c.expected).length),
    "Provide distinct DEV transports with either zero or twenty labelled cases",
  );
const frame = z.discriminatedUnion("type", [z.strictObject({ type: z.literal("ping") }), report]);
const credential = z.tuple([z.literal("trb"), z.uuid(), z.uuid(), z.string().regex(/^[a-f0-9]{64}$/)]);
const tags = ["bridge"];
type Agent = typeof agents.$inferSelect;
export function shadow(r: Report): Landscape {
  const change = r.transport;
  const L: Landscape = {
    systems: [
      { sid: r.system, role: "DEV", line: "N", client: "", components: {} },
      { sid: "SHADOW_QA", role: "QAS", line: "N", client: "", components: r.qa.components },
      { sid: "SHADOW_PRD", role: "PRD", line: "N", client: "", components: r.prod.components },
    ],
    objects: [],
    state: {},
    config: {},
    transports: [],
  };
  for (const s of L.systems) L.state[s.sid] = { objects: {}, customizing: [] };
  const items: Landscape["transports"][number]["items"] = [];
  for (const key of new Set([
    ...Object.keys(r.prod.objects),
    ...Object.keys(r.qa.objects),
    ...Object.keys(r.sources),
  ])) {
    const versions: Landscape["objects"][number]["versions"] = [];
    for (const [system, baseline] of [
      ["SHADOW_PRD", r.prod],
      ["SHADOW_QA", r.qa],
    ] as const) {
      const source = baseline.objects[key];
      if (!source) continue;
      let v = versions.find((x) => x.source === source)?.v;
      if (!v) {
        v = versions.length + 1;
        versions.push({ v, source });
      }
      L.state[system]!.objects[key] = v;
    }
    const source = r.sources[key];
    if (source) {
      const v = versions.length + 1;
      versions.push({ v, source, transport: change });
      items.push({ key, v, op: "modify" });
      L.state[r.system]!.objects[key] = v;
    }
    L.objects.push({ key, package: r.package, versions });
  }
  L.transports.push({
    id: change,
    kind: "transport",
    description: "Bridge DEV change",
    author: r.owner,
    status: r.released ? "released" : "modifiable",
    tasks: r.tasks.map((t) => ({ id: t.id, owner: t.owner, status: t.released ? "released" : "modifiable" })),
    sourceSystem: r.system,
    items,
    customizing: [],
    imported: {},
    attributes: {},
  });
  return L;
}

async function lookup(tx: Tx, workspaceId: string, id: string, token: string, lock = false) {
  const query = tx
    .select({ agent: agents })
    .from(agents)
    .innerJoin(workspaces, eq(agents.workspaceId, workspaces.id))
    .innerJoin(orgPlans, eq(orgPlans.organizationId, workspaces.organizationId))
    .where(
      and(
        eq(agents.id, id),
        eq(agents.workspaceId, workspaceId),
        eq(agents.tokenHash, hash(token)),
        isNull(agents.revokedAt),
        gt(agents.expiresAt, new Date()),
        eq(orgPlans.plan, "enterprise"),
        eq(workspaces.demo, false),
      ),
    );
  return (await (lock ? query.for("update", { of: agents }) : query))[0]?.agent;
}
async function processFrame(db: Db, a: Agent, token: string, message: z.infer<typeof frame>) {
  const ws = a.workspaceId;
  if (message.type === "ping") {
    await withWorkspace(db, ws, async (tx) => {
      if (!(await lookup(tx, ws, a.id, token, true))) throw Error("Revoked");
      await tx.update(agents).set({ lastSeen: new Date() }).where(eq(agents.id, a.id));
    });
    return {};
  }
  const r = message;
  if (
    a.system !== r.system ||
    a.package !== r.package ||
    !a.cases.some((c) => c.transport === r.transport) ||
    r.tasks.some((t) => !t.id.startsWith(a.system)) ||
    r.checks.critical > r.checks.atc ||
    Date.parse(r.observedAt) > Date.now() + 5000 ||
    Date.parse(r.observedAt) < Date.now() - 300000
  )
    throw Error("Out of scope");
  const fingerprint = hash(JSON.stringify({ ...r, observedAt: null }));
  const previous = (tx: Tx) =>
    tx
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.agentId, a.id), eq(runs.fingerprint, fingerprint)))
      .limit(1);
  const duplicate = await withWorkspace(db, ws, async (tx) => {
    if (!(await lookup(tx, ws, a.id, token))) throw Error("Revoked");
    return (await previous(tx))[0];
  });
  if (duplicate) return duplicate;
  const landscape = shadow(r);
  const check = async (target: string) => {
    const result = await review({
      landscape,
      request: { change: r.transport, target },
      workspace: ws,
      mode: "local",
      noCache: true,
      offlineReason: "Bridge shadow review uses local rules only",
    });
    if (r.checks.alerts || r.checks.critical) {
      result.decision = "BLOCK";
      result.needsHuman = true;
    } else if (r.checks.atc && result.decision === "PASS") {
      result.decision = "WARN";
      result.needsHuman = true;
    }
    if (result.decision === "BLOCK") result.rc = Math.max(result.rc, 8);
    if (result.decision === "WARN") result.rc = Math.max(result.rc, 4);
    if (r.checks.atc || r.checks.alerts)
      result.basis +=
        " · ATC findings " +
        r.checks.atc +
        " (" +
        r.checks.critical +
        " high priority), ABAP Unit alerts " +
        r.checks.alerts;
    return result;
  };
  const qa = await check("SHADOW_QA"),
    prod = await check("SHADOW_PRD");
  return withWorkspace(db, ws, async (tx) => {
    if (!(await lookup(tx, ws, a.id, token, true))) throw Error("Revoked");
    const prior = (await previous(tx))[0];
    if (prior) return prior;
    const save = (out: typeof qa) =>
      saveReview(tx, ws, out, {
        via: "bridge",
        actorType: "system",
        actorId: a.id,
        keySource: "none",
        mode: "local",
      });
    const qaId = await save(qa),
      prodId = await save(prod);
    const verdict = [qa.decision, prod.decision].includes("BLOCK")
      ? "BLOCK"
      : [qa.decision, prod.decision].includes("WARN")
        ? "WARN"
        : "PASS";
    const [row] = await tx
      .insert(runs)
      .values({
        workspaceId: ws,
        agentId: a.id,
        transport: r.transport,
        fingerprint,
        observedAt: new Date(r.observedAt),
        completedAt: new Date(),
        qa: qaId,
        prod: prodId,
        checks: {
          ...r.checks,
          changedAt: r.changedAt,
          qaSnapshot: r.qa.capturedAt,
          prodSnapshot: r.prod.capturedAt,
        },
        verdict,
      })
      .returning({ id: runs.id });
    return row;
  });
}

export function mountBridge(app: App, p: Platform) {
  const db = p.db;
  app.get("/bridge/connect", async (c, next) => {
    if (c.req.header("origin") || c.req.header("upgrade")?.toLowerCase() !== "websocket")
      return c.body(null, 403);
    const token = c.req.header("authorization")?.match(/^Bearer (trb\..+)$/)?.[1] ?? "";
    const parsed = credential.safeParse(token.split("."));
    if (!parsed.success) return c.body(null, 401);
    const [, ws, id] = parsed.data;
    const a = await withWorkspace(db, ws, (tx) => lookup(tx, ws, id, token));
    if (!a) return c.body(null, 401);
    let busy = false;
    let timer: ReturnType<typeof setTimeout>;
    return upgradeWebSocket(() => ({
      onOpen(_, socket) {
        timer = setTimeout(() => socket.close(1001, "Idle"), 90000);
        timer.unref();
      },
      async onMessage(event, socket) {
        if (busy || typeof event.data !== "string" || Buffer.byteLength(event.data) > maxFrame) {
          socket.close(1008, "Unsupported frame");
          return;
        }
        busy = true;
        try {
          timer.refresh();
          const m = frame.parse(JSON.parse(event.data));
          const result = await processFrame(db, a, token, m);
          socket.send(JSON.stringify({ type: "ack", for: m.type, ...result }));
        } catch {
          socket.close(1008, "Review unavailable");
        } finally {
          busy = false;
        }
      },
      onClose() {
        clearTimeout(timer);
      },
      onError() {
        clearTimeout(timer);
      },
    }))(c, next);
  });

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/bridge",
      summary: "Enroll a DEV reader and optionally register 20 expected decisions",
      tags,
      request: { body: { required: true, ...json(setup) } },
      responses: ok,
    }),
    async (c) => {
      const who = principalOf(c);
      requirePermission(who, "workspaces:manage");
      if (who.kind !== "user" || who.workspace.demo || who.workspace.plan !== "enterprise")
        throw new ServiceError(403, "Enterprise administrator session required");
      const workspaceId = who.workspace.id,
        id = randomUUID(),
        token = ["trb", workspaceId, id, randomBytes(32).toString("hex")].join(".");
      const input = c.req.valid("json"),
        expiresAt = new Date(Date.now() + 90 * 86400000);
      await withWorkspace(db, workspaceId, async (tx) => {
        await tx.insert(agents).values({ ...input, id, workspaceId, tokenHash: hash(token), expiresAt });
        await appendAudit(tx, workspaceId, {
          ...actorOf(who),
          action: "bridge.enroll",
          subjectType: "agent",
          subjectId: id,
          data: { system: input.system, package: input.package, count: input.cases.length },
        });
      });
      c.header("Cache-Control", "no-store");
      return c.json({ id, token, expiresAt: expiresAt.toISOString() }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/bridge/{id}",
      tags,
      summary: "Revoke a bridge credential",
      request: { params: z.object({ id: z.uuid() }) },
      responses: ok,
    }),
    async (c) => {
      const who = principalOf(c);
      requirePermission(who, "workspaces:manage");
      if (who.kind !== "user" || who.workspace.demo)
        throw new ServiceError(403, "Administrator session required");
      const ws = who.workspace.id,
        id = c.req.valid("param").id;
      await withWorkspace(db, ws, async (tx) => {
        const [row] = await tx
          .update(agents)
          .set({ revokedAt: new Date() })
          .where(and(eq(agents.workspaceId, ws), eq(agents.id, id), isNull(agents.revokedAt)))
          .returning({ id: agents.id });
        if (!row) throw new ServiceError(404, "Agent not found");
        await appendAudit(tx, ws, {
          ...actorOf(who),
          action: "bridge.revoke",
          subjectType: "agent",
          subjectId: id,
          data: {},
        });
      });
      return c.json({ revoked: true }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/bridge",
      tags,
      summary: "Agents, shadow reviews and first-attempt live case results",
      responses: ok,
    }),
    async (c) => {
      const who = principalOf(c);
      requirePermission(who, "reviews:read");
      const ws = who.workspace.id;
      c.header("Cache-Control", "private, no-store");
      const data = await withWorkspace(db, ws, async (tx) => {
        const list = await tx
          .select()
          .from(agents)
          .where(eq(agents.workspaceId, ws))
          .orderBy(desc(agents.createdAt));
        const recent = await tx
          .select()
          .from(runs)
          .where(eq(runs.workspaceId, ws))
          .orderBy(desc(runs.completedAt))
          .limit(50);
        const first = await tx
          .selectDistinctOn([runs.agentId, runs.transport], {
            agent: runs.agentId,
            transport: runs.transport,
            verdict: runs.verdict,
            checks: runs.checks,
            completed: runs.completedAt,
          })
          .from(runs)
          .where(eq(runs.workspaceId, ws))
          .orderBy(asc(runs.agentId), asc(runs.transport), asc(runs.completedAt));
        return {
          agents: list.map(({ tokenHash: _hash, cases, ...a }) => ({
            ...a,
            results: cases
              .filter((x) => x.expected)
              .map((x) => {
                const result = first.find((y) => y.agent === a.id && y.transport === x.transport);
                const changedAt = (result?.checks as { changedAt?: string | null } | undefined)?.changedAt;
                const duration = result && changedAt ? +result.completed - Date.parse(changedAt) : NaN;
                return {
                  ...x,
                  actual: result?.verdict ?? null,
                  ms: Number.isFinite(duration) && duration >= 0 ? duration : null,
                };
              }),
          })),
          recent,
        };
      });
      return c.json(data, 200);
    },
  );
}
