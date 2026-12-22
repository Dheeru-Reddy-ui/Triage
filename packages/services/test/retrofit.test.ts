import { LandscapeIndex } from "@triage/core";
import { schema, withWorkspace } from "@triage/db";
import { demoLandscape } from "@triage/evals/demo";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { kestrelRetrofit, mergeRetrofit, previewRetrofit, retrofitQueue } from "../src/retrofit";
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
});
