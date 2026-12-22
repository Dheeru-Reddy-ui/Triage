import { AiRouter, PromptRegistry } from "@triage/ai";
import { MockProviders, STANDIN_REGISTRY } from "@triage/ai/testing";
import { schema } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, harness, type Session } from "./helpers";

type Item = {
  id: string;
  key: string;
  kind: string;
  revision: string;
  candidate: string | null;
  project: string | null;
  reason: string;
  choices: string[];
};
describe("Retrofit studio", () => {
  let h: Harness;
  let admin: Session;
  let auditor: Session;
  let other: Session;
  const L = demoLandscape();
  beforeAll(async () => {
    h = await harness({ reviews: { landscape: () => L, offlineReason: "no provider" } });
    admin = await h.t.signUp("dev@acme.test", "Dev Owner");
    const { organizationId } = await h.t.createOrg(admin, "Retrofit");
    auditor = await h.t.signUp("audit@acme.test", "Audit Reader");
    await h.t.db.insert(schema.members).values({ organizationId, userId: auditor.userId, role: "auditor" });
    other = await h.t.signUp("owner@other.test", "Other Owner");
    await h.t.createOrg(other, "Other Group");
  }, 60000);
  afterAll(async () => {
    await h?.t.close();
  });
  const queue = async (as = admin) => {
    const r = await h.req("GET", "/v1/retrofit", { as });
    expect(r.status).toBe(200);
    return ((await r.json()) as { items: Item[] }).items;
  };
  const detail = async (row: Item) =>
    (await (await h.req("GET", "/v1/retrofit/" + row.id, { as: admin })).json()) as Item;
  const merge = (row: Item, as = admin, choices: string[] = []) =>
    h.req("POST", "/v1/retrofit/" + row.id + "/merge", { as, body: { revision: row.revision, choices } });
  it("previews a checked merge, rejects stale and unauthorized writes, and isolates revisions", async () => {
    const rows = await queue();
    expect(rows.map((r) => r.kind)).toEqual(["auto", "semi", "manual", "manual"]);
    const [first, second, conflict, template] = rows as [Item, Item, Item, Item];
    const preview = await detail(second);
    expect(preview.candidate).toContain("VALUE 12.");
    expect(preview.candidate).toContain("Returns");
    expect((await merge(preview, auditor)).status).toBe(403);
    expect((await merge(template, admin, ["maintenance"])).status).toBe(409);
    expect((await merge(conflict)).status).toBe(409);
    const refused = await h.req("POST", "/v1/retrofit/" + conflict.id + "/suggest", { as: admin });
    expect(await refused.json()).toMatchObject({ candidate: null, kind: "manual" });
    expect((await merge(preview)).status).toBe(200);
    expect((await merge(preview)).status).toBe(409);
    expect((await merge(first)).status).toBe(409);
    expect((await queue())[1]?.kind).toBe("merged");
    expect((await queue(other))[1]?.kind).toBe("semi");
    const resolve = (as: Session, body: unknown) =>
      h.req("POST", "/v1/retrofit/" + template.id + "/resolve", { as, body });
    const { revision, project } = await detail(template);
    const done = { revision, note: "The template owner approved it", source: project };
    expect((await resolve(auditor, done)).status).toBe(403);
    expect((await resolve(admin, { ...done, note: "ok" })).status).toBe(400);
    expect((await resolve(admin, { ...done, source: undefined })).status).toBe(400);
    expect((await resolve(admin, { ...done, revision: "0".repeat(64) })).status).toBe(409);
    expect((await resolve(admin, done)).status).toBe(200);
    expect((await queue()).at(-1)?.kind).toBe("merged");
    expect((await queue(other)).at(-1)?.kind).toBe("manual");
  }, 60000);
  it("routes a scripted reasoner answer through the guard and rechecks it before acceptance", async () => {
    const mock = await new MockProviders().start();
    try {
      const router = new AiRouter({
        registry: mock.registry(STANDIN_REGISTRY),
        prompts: PromptRegistry.load(),
        keys: () => undefined,
      });
      let request = "";
      mock.responder = (_provider, body) => {
        request = JSON.stringify(body);
        return { content: JSON.stringify({ type: "merge", choices: ["maintenance"] }) };
      };
      const { createApp } = await import("../src/app");
      const app = createApp({ platform: h.platform, reviews: { landscape: () => L, router } });
      const row = (await queue()).find((r) => r.key === "PROG:ZR_STORE_TAX");
      if (!row) throw new Error("Missing conflict");
      const result = await app.request("/v1/retrofit/" + row.id + "/suggest", {
        method: "POST",
        headers: admin.headers,
      });
      expect(result.status).toBe(200);
      expect(request).toContain("<untrusted");
      const suggestion = (await result.json()) as Item;
      expect(suggestion).toMatchObject({ kind: "semi", candidate: expect.stringContaining("VALUE 12.") });
      expect((await detail(row)).candidate).toBeNull();
      expect((await merge(suggestion, admin, suggestion.choices)).status).toBe(200);
    } finally {
      await mock.stop();
    }
  }, 60000);
});
