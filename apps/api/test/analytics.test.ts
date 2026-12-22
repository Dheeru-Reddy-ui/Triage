import { once } from "node:events";
import { createServer } from "node:net";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { landscapeSource } from "@triage/ingest";
import { smtpMailer } from "@triage/services";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { runAnalytics } from "../src/analytics";
import { harness } from "./helpers";

it("isolates hourly scans, checks membership and retries weekly delivery once per subscriber", async () => {
  const L = demoLandscape(),
    land = landscapeSource({ landscape: () => L });
  let now = new Date("2026-12-13T16:00Z");
  const h = await harness(
    { reviews: { landscape: () => L }, land },
    { platform: { env: { SMTP_URL: "mock" }, now: () => now } },
  );
  try {
    const user = await h.t.signUp("reader@acme.test");
    const { workspaceId, organizationId } = await h.t.createOrg(user, "Acme <SAP>");
    const db = h.t.db;
    const other = await h.t.createOrg(await h.t.signUp("other@acme.test"), "Second");
    const get = (path: string) => h.req("GET", "/v1/analytics" + path, { as: user });
    const set = (enabled: boolean, as: typeof user | string = user) =>
      h.req("PUT", "/v1/analytics/digest", { as, body: { enabled } });
    expect((await get("?days=366")).status).toBe(400);
    expect(await (await get("?days=7")).json()).toMatchObject({ days: 7, digest: { enabled: false } });
    expect(await (await get("/drift")).json()).toMatchObject({
      history: [
        {
          comparisons: expect.arrayContaining([
            expect.objectContaining({ left: "K4Q", right: "K5D", axis: "N vs N+1" }),
            expect.objectContaining({ left: "K4Q", right: "K4P", axis: "QAS vs PRD" }),
          ]),
        },
      ],
    });
    expect(
      await withWorkspace(db, other.workspaceId, (tx) => tx.select().from(schema.driftScans)),
    ).toHaveLength(0);
    expect((await set(true, await h.token(workspaceId, user.userId, ["changes:read"]))).status).toBe(403);
    await db.update(schema.users).set({ emailVerified: false }).where(eq(schema.users.id, user.userId));
    expect((await set(true)).status).toBe(403);
    const verification = await h.t.call(
      "/send-verification-email",
      { email: "reader@acme.test", callbackURL: "/app" },
      user,
    );
    expect(verification.status).toBe(200);
    const link = h.t.links.find((x) => x.purpose === "verify");
    expect(link?.to).toBe("reader@acme.test");
    const url = new URL(link?.url ?? "");
    const verified = await h.t.call("/verify-email" + url.search, undefined, user);
    expect([200, 302]).toContain(verified.status);
    expect((await set(true)).status).toBe(200);
    await db
      .update(schema.workspaces)
      .set({ name: "Acme <SAP>" })
      .where(eq(schema.workspaces.id, workspaceId));
    const sent: string[] = [];
    let html = "";
    // Loopback SMTP exercises the actual MIME transport without external delivery.
    const received: string[] = [];
    const smtp = createServer((socket) => {
      socket.setTimeout(5000, () => socket.destroy());
      socket.write("220 localhost ready\r\n");
      let content = false,
        buffer = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        buffer += chunk;
        while (buffer.includes("\r\n")) {
          const end = buffer.indexOf("\r\n");
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (content && line !== ".") {
            received.push(line);
            continue;
          }
          if (line === "DATA") {
            content = true;
            socket.write("354 send message\r\n");
            continue;
          }
          if (line === "QUIT") {
            socket.end("221 bye\r\n");
            return;
          }
          content = false;
          socket.write("250 OK\r\n");
        }
      });
    });
    smtp.listen(0, "127.0.0.1");
    await once(smtp, "listening");
    try {
      const address = smtp.address();
      if (!address || typeof address === "string") throw new Error("Missing local SMTP port");
      const deliver = smtpMailer("smtp://127.0.0.1:" + address.port);
      const tick = () =>
        runAnalytics(db, land, workspaceId, now, async (m) => {
          await deliver(m);
          html = m.html;
          sent.push(...m.to);
        });
      await tick();
      expect(sent).toHaveLength(0);
      now = new Date("2026-12-14T00:01Z");
      expect(
        await runAnalytics(db, land, workspaceId, now, async () => {
          throw Error("temporary");
        }),
      ).toBe(1);
      await tick();
      expect(sent).toHaveLength(0);
      now = new Date("2026-12-14T01:01Z");
      await Promise.all([tick(), tick()]);
      await tick();
      expect(sent).toEqual(["reader@acme.test"]);
      expect(html).toContain("&lt;SAP&gt;");
      expect(received.join("\n")).toContain("To: reader@acme.test");
      expect(received.join("\n")).toContain("multipart/alternative");
      expect(((await (await get("/drift")).json()) as { history: unknown[] }).history).toHaveLength(2);
      now = new Date("2026-12-21T01:01Z");
      await db.update(schema.users).set({ emailVerified: false }).where(eq(schema.users.id, user.userId));
      await tick();
      expect(sent).toHaveLength(1);
      expect((await set(false)).status).toBe(200);
      await db.update(schema.users).set({ emailVerified: true }).where(eq(schema.users.id, user.userId));
      await tick();
      expect(sent).toHaveLength(1);
      expect((await set(true)).status).toBe(200);
      now = new Date("2026-12-28T01:01Z");
      let attempts = 0;
      for (let i = 0; i < 7; i++) {
        await runAnalytics(db, land, workspaceId, now, async () => {
          attempts++;
          throw Error("unavailable");
        });
        now = new Date(+now + 3600000);
      }
      expect(attempts).toBe(5);
      now = new Date("2027-01-04T01:01Z");
      await tick();
      expect(sent).toHaveLength(2);
      await db.delete(schema.members).where(eq(schema.members.organizationId, organizationId));
      now = new Date("2027-01-11T01:01Z");
      await tick();
      expect(sent).toHaveLength(2);
    } finally {
      smtp.close();
    }
  } finally {
    await h.t.close();
  }
}, 60000);
