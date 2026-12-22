import { createHash } from "node:crypto";
import { createRoute, z } from "@hono/zod-openapi";
import { appendAudit, schema, withWorkspace } from "@triage/db";
import { actorOf, requirePermission, ServiceError } from "@triage/services";
import { parse } from "csv-parse/sync";
import { desc, eq } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import type { LandscapeSource } from "./landscape";
import { type App, type Platform, principalOf } from "./platform";
import { json, ok } from "./responses";

const tags = ["integrations"];
const mapping = z.object({
  ref: z.string(),
  description: z.string(),
  author: z.string(),
  ticket: z.string(),
});
const upload = z.strictObject({
  csv: z.string().min(1).max(500000),
  mapping: mapping.optional(),
  confirm: z.string().length(64).optional(),
});
const { ticketLinks, importedChanges } = schema;

export function preview(input: z.infer<typeof upload>) {
  let parsed: { record: string[]; info: { lines: number } }[];
  try {
    // With `info`, each row comes with its position; the package's types leave that out.
    parsed = parse(input.csv, {
      info: true,
      bom: true,
      skip_empty_lines: true,
      trim: true,
      max_record_size: 4096,
      delimiter: input.csv.split("\n")[0]?.includes(";") ? ";" : ",",
    }) as unknown as typeof parsed;
  } catch {
    throw new ServiceError(400, "Invalid CSV format or row length");
  }
  const headers = parsed.shift()?.record ?? [];
  const records = parsed.map((p) => p.record);
  if (
    !records.length ||
    records.length > 1000 ||
    headers.length > 50 ||
    new Set(headers).size !== headers.length ||
    headers.some((h) => !h)
  )
    throw new ServiceError(400, "Provide unique column names and 1–1000 rows");
  const find = (names: string[]) => headers.find((h) => names.includes(h.toLowerCase())) ?? "";
  const map = input.mapping ?? {
    ref: find(["ref", "transport", "trkorr"]),
    description: find(["description", "as4text"]),
    author: find(["author", "owner", "as4user"]),
    ticket: find(["ticket", "change document", "object_id"]),
  };
  const mapped =
    Object.values(map).every((h) => headers.includes(h)) && new Set(Object.values(map)).size === 4;
  const seen = new Set<string>();
  const rows = records.map((r, i) => {
    const read = (name: string) => r[headers.indexOf(name)]?.trim() ?? "";
    const ref = read(map.ref).toUpperCase(),
      ticket = read(map.ticket).toUpperCase(),
      author = read(map.author),
      description = read(map.description);
    const valid =
      mapped &&
      !seen.has(ref) &&
      /^[A-Z0-9]{3}K\d{6}$/.test(ref) &&
      /^[A-Z0-9_-]{1,64}$/.test(ticket) &&
      author.length > 0 &&
      author.length <= 100 &&
      description.length > 0 &&
      description.length <= 500 &&
      !(author + description).includes("\0");
    seen.add(ref);
    // The line in the file: blank lines count, and a record over several lines is named by its last.
    return { line: parsed[i]?.info.lines ?? i + 2, ref, ticket, author, description, valid };
  });
  const digest = createHash("sha256").update(JSON.stringify({ headers, map, rows })).digest("hex");
  return { headers, mapping: map, rows, digest };
}
export async function ticketStatus(
  p: Platform,
  workspaceId: string,
  provider: "jira" | "servicenow",
  ticket: string,
) {
  const jira = provider === "jira";
  const prefix = jira ? "JIRA" : "SERVICENOW";
  const env = p.env ?? {};
  const origin = env[prefix + "_URL"],
    auth = env[prefix + "_AUTHORIZATION"];
  if (!origin || !auth || env[prefix + "_WORKSPACE"] !== workspaceId)
    throw new ServiceError(503, "Configure a connector for this workspace");
  if (!(jira ? /^[A-Z][A-Z0-9_]+-\d+$/ : /^CHG\d+$/).test(ticket))
    throw new ServiceError(400, "Invalid ticket number");
  try {
    const url = new URL(
      jira
        ? "/rest/api/3/issue/" + ticket + "?fields=status"
        : "/api/now/table/change_request?sysparm_query=number%3D" +
            ticket +
            "&sysparm_fields=number,state&sysparm_display_value=true&sysparm_limit=1",
      origin,
    );
    if (
      url.protocol !== "https:" ||
      url.port ||
      !url.hostname.endsWith(jira ? ".atlassian.net" : ".service-now.com")
    )
      throw new Error();
    const r = await (p.fetch ?? fetch)(url, {
      redirect: "error",
      headers: { Authorization: auth, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    if (r.status === 404) throw new ServiceError(404, "Unknown ticket");
    if (!r.ok) throw new Error();
    const data = z
      .object({
        key: z.string().optional(),
        fields: z.object({ status: z.object({ name: z.string() }) }).optional(),
        result: z.array(z.object({ number: z.string(), state: z.string() })).optional(),
      })
      .parse(await r.json());
    if (!jira && Array.isArray(data.result) && !data.result.length)
      throw new ServiceError(404, "Unknown ticket");
    const status = jira ? data.fields?.status?.name : data.result?.[0]?.state;
    if (
      (jira ? data.key : data.result?.[0]?.number) !== ticket ||
      typeof status !== "string" ||
      !status ||
      status.length > 120
    )
      throw new Error();
    return status;
  } catch (e) {
    if (e instanceof ServiceError) throw e;
    throw new ServiceError(503, "Ticket provider unavailable or invalid response");
  }
}
export function mountConnectors(app: App, p: Platform, land: LandscapeSource) {
  app.use("/v1/changes/import", bodyLimit({ maxSize: 1048576 }));
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/changes/import",
      summary: "Preview or confirm a ChaRM metadata import",
      tags,
      request: { body: { required: true, ...json(upload) } },
      responses: ok,
    }),
    async (c) => {
      const a = principalOf(c);
      requirePermission(a, "changes:write");
      const workspaceId = a.workspace.id;
      const b = c.req.valid("json"),
        result = preview(b);
      if (!b.confirm) return c.json({ ...result, imported: 0 }, 200);
      if (result.digest !== b.confirm || result.rows.some((r) => !r.valid))
        throw new ServiceError(409, "Correct the rows and preview again");
      await withWorkspace(p.db, workspaceId, async (tx) => {
        const inserted = await tx
          .insert(importedChanges)
          .values(
            result.rows.map(({ ref, ticket, author, description }) => ({
              workspaceId,
              ref,
              ticket,
              author,
              description,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: importedChanges.id });
        if (inserted.length !== result.rows.length)
          throw new ServiceError(409, "A transport was already imported. No rows added.");
        await appendAudit(tx, workspaceId, {
          ...actorOf(a),
          action: "charm.import",
          subjectType: "batch",
          subjectId: result.digest,
          data: { count: inserted.length },
        });
      });
      return c.json({ ...result, imported: result.rows.length }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/imports",
      tags,
      summary: "Imported ChaRM metadata and ticket links",
      responses: ok,
    }),
    async (c) => {
      const a = principalOf(c);
      requirePermission(a, "changes:read");
      const data = await withWorkspace(p.db, a.workspace.id, async (tx) => ({
        items: await tx.select().from(importedChanges).orderBy(desc(importedChanges.createdAt)).limit(1000),
        links: await tx.select().from(ticketLinks).orderBy(desc(ticketLinks.syncedAt)).limit(1000),
      }));
      return c.json(data, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/changes/{id}/ticket",
      tags,
      summary: "Verify a ticket and synchronize its current status",
      request: {
        params: z.object({ id: z.string().max(40) }),
        body: {
          required: true,
          ...json(z.object({ provider: z.enum(["jira", "servicenow"]), ticket: z.string().max(64) })),
        },
      },
      responses: ok,
    }),
    async (c) => {
      const a = principalOf(c);
      requirePermission(a, "changes:write");
      const workspaceId = a.workspace.id,
        ref = c.req.valid("param").id;
      const { provider, ticket } = c.req.valid("json");
      if (
        !land.index().transports.has(ref) &&
        !(
          await withWorkspace(p.db, workspaceId, (tx) =>
            tx.select().from(importedChanges).where(eq(importedChanges.ref, ref)),
          )
        )[0]
      )
        throw new ServiceError(404, "Unknown transport");
      const status = await ticketStatus(p, workspaceId, provider, ticket);
      await withWorkspace(p.db, workspaceId, async (tx) => {
        await tx
          .insert(ticketLinks)
          .values({ workspaceId, ref, provider, ticket, status })
          .onConflictDoUpdate({
            target: [ticketLinks.workspaceId, ticketLinks.ref],
            set: { ticket, status, provider, syncedAt: new Date() },
          });
        await appendAudit(tx, workspaceId, {
          ...actorOf(a),
          action: "ticket.sync",
          subjectType: "change",
          subjectId: ref,
          data: { ticket, provider, status },
        });
      });
      return c.json({ ref, ticket, provider, status }, 200);
    },
  );
}
