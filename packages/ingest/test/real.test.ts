import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { abapCatalog, buildAbap, buildCap, buildCpi, buildCr } from "../src/catalog";
import { buildLandscape } from "../src/replay/landscape";
import { type AbapGitSource, cloneDir, loadSources, type Source } from "../src/sources";

/**
 * Runs on the real sources when they have been fetched (`pnpm ingest fetch`); skipped otherwise, so
 * CI without the clones stays green. These are the P2 done-when numbers.
 */
const sources = loadSources().sources;
const present = (s: Source) => existsSync(`${cloneDir(s)}/.git`);
const all = sources.every(present);
const byId = (id: string) => sources.find((s) => s.id === id) as Source;
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

describe.skipIf(!all)("real sources", () => {
  it("replays every ABAP repository deterministically: >2,000 transports", async () => {
    const abap = sources.filter((s): s is AbapGitSource => s.kind === "abapgit");
    const first = await buildAbap(abap.map((source) => ({ source, dir: cloneDir(source) })));
    const L = first.landscape;
    expect(L.collisions).toEqual([]);
    expect(L.transports.length).toBeGreaterThan(2000);
    expect(new Set(L.transports.map((t) => t.id)).size).toBe(L.transports.length);
    // Every transport item names a version of an object that exists.
    const versions = new Set(L.objects.flatMap((o) => o.versions.map((v) => `${o.key}#${v.v}`)));
    for (const t of L.transports) for (const i of t.items) expect(versions.has(`${i.key}#${i.v}`)).toBe(true);
    // Exports are in order, and QAS/PRD imports never come before the export.
    for (let i = 1; i < L.transports.length; i++)
      expect((L.transports[i]?.exportedAt ?? "") >= (L.transports[i - 1]?.exportedAt ?? "")).toBe(true);
    for (const t of L.transports)
      for (const imp of Object.values(t.imported)) expect((imp.at ?? "") >= (t.exportedAt ?? "")).toBe(true);
    // Rebuilding the landscape from the same histories gives the same catalog.
    expect(
      hash(abapCatalog({ histories: first.histories, landscape: buildLandscape(first.histories) })),
    ).toBe(hash(abapCatalog(first)));
  }, 600_000);

  it("parses the CPI samples, the CAP projects and the Cloudification Repository", async () => {
    const cpiSource = byId("cpi-recipes");
    const sflight = byId("cap-sflight");
    const risk = byId("cap-risk-management");
    const crSource = byId("cloudification");
    if (
      cpiSource.kind !== "cpi" ||
      sflight.kind !== "cap" ||
      risk.kind !== "cap" ||
      crSource.kind !== "cloudification"
    )
      throw new Error("unexpected source kinds");
    const cpi = await buildCpi(cpiSource, cloneDir(cpiSource));
    expect(cpi.iflows.length).toBeGreaterThan(300);
    expect(cpi.iflows.every((f) => f.adapters.length + f.steps.length > 0)).toBe(true);
    const cap = await buildCap(sflight, cloneDir(sflight));
    expect(cap.errors).toEqual([]);
    expect(cap.mta[0]?.model.id).toBe("capire.sflight");
    expect(cap.cds.flatMap((c) => c.model.entities.map((e) => e.name))).toContain("sap.fe.cap.travel.Travel");
    const edmx = await buildCap(risk, cloneDir(risk));
    expect(edmx.errors).toEqual([]);
    expect(edmx.edmx[0]?.model.entityTypes.length).toBe(36);
    const cr = await buildCr(crSource, cloneDir(crSource));
    expect(cr.entries.length).toBeGreaterThan(50_000);
  }, 600_000);
});
