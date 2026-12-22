import { LandscapeIndex } from "@triage/core";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  kestrelRetrofit,
  mergeRetrofit,
  previewRetrofit,
  resolveRetrofit,
  retrofitQueue,
} from "../src/retrofit";
import { type TestPlatform, testPlatform } from "../src/testing";

describe("Retrofit validation and storage", () => {
  let p: TestPlatform;
  let ws: string;
  let second: string;
  const actor = { actorType: "user" as const, actorId: "lena", actorName: "Lena" };
  const line = kestrelRetrofit(new LandscapeIndex(demoLandscape()));
  const key = "PROG:ZR_STORE_TAX";
  let id: string;
  beforeAll(async () => {
    p = await testPlatform();
    const user = await p.signUp("lena@example.test", "Lena");
    ws = (await p.createOrg(user, "North")).workspaceId;
    second = (await p.createOrg(user, "South")).workspaceId;
    id = (await retrofitQueue(p.db, ws, line)).items.find((r) => r.key === key)?.id ?? "";
  }, 60000);
  afterAll(async () => {
    await p?.close();
  });
  it("only offers resolutions that pass abaplint and any required tests", async () => {
    const ask = vi.fn(async () => ["maintenance" as const]);
    const preview = () => previewRetrofit(p.db, ws, line, id, ask);
    expect(await preview()).toMatchObject({ kind: "semi", candidate: expect.stringContaining("VALUE 12.") });
    expect(await previewRetrofit(p.db, ws, line, id, async () => ["both"])).toMatchObject({
      kind: "manual",
      candidate: null,
      reason: expect.stringContaining("abaplint"),
    });
    const version = line.idx.version(key, 2);
    if (!version) throw new Error("No maintenance source");
    version.attrs = { unitTests: true };
    const missing = await preview();
    expect(missing).toMatchObject({ kind: "manual", candidate: null });
    expect(ask).toHaveBeenCalledTimes(1);
    line.runUnit = async () => false;
    expect(await preview()).toMatchObject({ kind: "manual", candidate: null });
    line.runUnit = async () => true;
    const checked = await preview();
    expect(checked.kind).toBe("semi");
    line.runUnit = async () => false;
    await expect(mergeRetrofit(p.db, ws, line, id, actor, checked)).rejects.toThrow("ABAP Unit");
    line.runUnit = async () => true;
    const results = await Promise.allSettled([
      mergeRetrofit(p.db, ws, line, id, actor, checked),
      mergeRetrofit(p.db, ws, line, id, actor, checked),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rows = (workspace: string) =>
      withWorkspace(p.db, workspace, (tx) => tx.select().from(schema.retrofitItems));
    expect(await rows(ws)).toHaveLength(1);
    expect(await rows(second)).toEqual([]);
    await expect(
      withWorkspace(p.db, ws, (tx) => tx.update(schema.retrofitItems).set({ source: "changed" })),
    ).rejects.toThrow();
  }, 30000);

  it("records a change handled by hand, so later transports for the object can go on", async () => {
    const demo = kestrelRetrofit(new LandscapeIndex(demoLandscape()));
    const L = demo.idx.landscape;
    const first = demo.idx.transports.get("K4DK900218");
    const total = "PROG:ZR_STORE_TOTAL";
    const two = demo.idx.version(total, 2)?.source;
    if (!first || !two) throw new Error("No sample");
    const later = two.replace("VALUE 1.", "VALUE 2.");
    const own = {
      ...demo,
      idx: new LandscapeIndex({
        ...L,
        objects: L.objects.map((o) =>
          o.key === total
            ? { ...o, versions: [...o.versions, { v: 4, source: later, transport: "K4DK900219" }] }
            : o,
        ),
        transports: [
          ...L.transports.map((t) =>
            t === first
              ? { ...t, items: t.items.map((i) => (i.key === total ? { ...i, op: "delete" as const } : i)) }
              : t,
          ),
          { ...first, id: "K4DK900219", items: [{ key: total, v: 4, op: "modify" as const }] },
        ],
      }),
    };
    const row = async (ref: string) => {
      const found = (await retrofitQueue(p.db, second, own)).items.find(
        (r) => r.key === total && r.change === ref,
      );
      if (!found) throw new Error("Missing " + ref);
      return found;
    };
    const resolve = (r: { id: string; revision: string }, body: { note?: string; source?: string }) =>
      resolveRetrofit(p.db, second, own, r.id, actor, {
        revision: r.revision,
        note: "Applied by hand in K5D",
        ...body,
      });
    const held = await row("K4DK900219");
    expect(held).toMatchObject({
      kind: "manual",
      canResolve: false,
      reason: expect.stringContaining("earlier"),
    });
    await expect(resolve(held, { source: later })).rejects.toThrow("earlier transport");
    const manual = await row("K4DK900218");
    expect(manual).toMatchObject({ kind: "manual", canResolve: true, needsSource: true });
    await expect(resolve(manual, {})).rejects.toThrow("Include the project source");
    await expect(resolve(manual, { source: "REPORT zr_store_total.\nWRITE" })).rejects.toThrow("abaplint");
    await resolve(manual, { source: two });
    expect(await row("K4DK900218")).toMatchObject({ kind: "merged", canResolve: false });
    await expect(resolve(manual, { source: two })).rejects.toThrow();
    // The next change compares with the state just recorded, and merges on its own again.
    const free = await row("K4DK900219");
    expect(free.kind).toBe("auto");
    await mergeRetrofit(p.db, second, own, free.id, actor, { revision: free.revision, choices: [] });
    expect((await row("K4DK900219")).kind).toBe("merged");
    const events = await withWorkspace(p.db, second, (tx) => tx.select().from(schema.auditEvents));
    expect(events.find((e) => e.action === "retrofit.resolved")?.data).toMatchObject({
      note: "Applied by hand in K5D",
      method: "manual",
    });
  }, 30000);
});
