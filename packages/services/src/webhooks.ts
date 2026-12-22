import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import { type Db, schema, type Tx, withWorkspace } from "@triage/db";
import type { ActivityFn } from "@triage/workflows/engine";
import { and, asc, eq, isNull } from "drizzle-orm";
import ipaddr from "ipaddr.js";
import { ServiceError } from "./errors";
import type { ReleaseRuntimeOptions } from "./releases/runtime";
import type { WorkflowClient } from "./releases/service";

const { webhooks, deliveries } = schema;
export function hookUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ServiceError(400, "Invalid webhook URL");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.search ||
    isIP(url.hostname) ||
    url.hostname.startsWith("[") ||
    !url.hostname.includes(".") ||
    url.hostname.endsWith(".local")
  )
    throw new ServiceError(
      400,
      "Use a public HTTPS hostname on port 443 without credentials, query or fragment",
    );
  return url;
}
export function publicAddress(address: string) {
  if (!ipaddr.isValid(address)) return false;
  const ip = ipaddr.parse(address);
  return (
    ip.range() === "unicast" &&
    (ip.kind() === "ipv4" || (ip as ipaddr.IPv6).match(ipaddr.parse("2000::") as ipaddr.IPv6, 3))
  );
}
export async function pinHost(host: string) {
  const records = await lookup(host, { all: true });
  const first = records[0];
  if (!first || !records.every((r) => publicAddress(r.address)))
    throw new ServiceError(400, "Webhook must resolve only to public addresses");
  return first;
}
export function signature(secret: string, id: string, ts: string, payload: string) {
  return (
    "sha256=" +
    createHmac("sha256", secret)
      .update(ts + "." + id + "." + payload)
      .digest("hex")
  );
}
async function post(url: URL, payload: string, headers: Record<string, string>) {
  const record = await pinHost(url.hostname);
  return new Promise<number>((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        agent: false,
        family: record.family,
        lookup: (_host, _opt, done) => done(null, record.address, record.family),
        headers,
        signal: AbortSignal.timeout(10000),
      },
      (res) => {
        resolve(res.statusCode ?? 0);
        res.destroy();
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}
export function webhookActivity(
  o: Pick<ReleaseRuntimeOptions, "db" | "openSecret">,
  send = post,
): ActivityFn {
  return async (input, ctx) => {
    const id = (input as { id: string }).id;
    const ws = ctx.workspaceId;
    const [row] = await withWorkspace(o.db, ws, (tx) =>
      tx
        .select()
        .from(deliveries)
        .innerJoin(webhooks, eq(webhooks.id, deliveries.hookId))
        .where(and(eq(deliveries.id, id), eq(deliveries.workspaceId, ws))),
    );
    if (!row || row.webhook_deliveries.status === "delivered") return;
    const hook = row.webhooks;
    const payload = row.webhook_deliveries.payload;
    let status = 0;
    if (!hook.disabledAt && o.openSecret) {
      try {
        const key = await o.openSecret(ws, "webhook:" + hook.id, hook.secret);
        const ts = String(Math.floor(Date.now() / 1000));
        status = await send(hookUrl(hook.url), payload, {
          "content-type": "application/json",
          "x-triage-delivery": id,
          "x-triage-timestamp": ts,
          "x-triage-signature": signature(key, id, ts, payload),
        });
      } catch {
        /* Never log URLs or request bodies on delivery failure. */
      }
    }
    const ok = status >= 200 && status < 300;
    const retry = !ok && !hook.disabledAt && (!status || status === 429 || status === 408 || status >= 500);
    await withWorkspace(o.db, ws, (tx) =>
      tx
        .update(deliveries)
        .set({
          attempts: ctx.attempt,
          httpStatus: status || null,
          updatedAt: new Date(),
          status: ok ? "delivered" : retry && ctx.attempt < 5 ? "retrying" : "failed",
        })
        .where(eq(deliveries.id, id)),
    );
    if (retry) throw new Error("Transient webhook failure");
    return { status };
  };
}
export async function enqueueWebhooks(tx: Tx, workspaceId: string, event: Record<string, string>) {
  const hooks = await tx
    .select({ id: webhooks.id })
    .from(webhooks)
    .where(and(eq(webhooks.workspaceId, workspaceId), isNull(webhooks.disabledAt)));
  if (hooks.length)
    await tx
      .insert(deliveries)
      .values(hooks.map((h) => ({ workspaceId, hookId: h.id, payload: JSON.stringify(event) })));
}
export async function dispatchWebhooks(db: Db, workspaceId: string, workflows: WorkflowClient) {
  const pending = await withWorkspace(db, workspaceId, (tx) =>
    tx
      .select({ id: deliveries.id })
      .from(deliveries)
      .where(and(eq(deliveries.workspaceId, workspaceId), eq(deliveries.status, "queued")))
      .orderBy(asc(deliveries.createdAt))
      .limit(100),
  );
  for (const { id } of pending) {
    await workflows.start({ id, workspaceId }, "webhook", { id });
    await withWorkspace(db, workspaceId, (tx) =>
      tx
        .update(deliveries)
        .set({ status: "scheduled" })
        .where(and(eq(deliveries.id, id), eq(deliveries.status, "queued"))),
    );
  }
}
