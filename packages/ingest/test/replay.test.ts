import { deriveActive, type Landscape } from "@triage/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseLog } from "../src/git/log";
import { hydrate, isBinary, reviewVersions } from "../src/replay/hydrate";
import { buildLandscape, descriptionOf, mergeInto, ticketOf, userOf } from "../src/replay/landscape";
import { type RepoHistory, replayRepo } from "../src/replay/replay";
import { DOT_ABAPGIT, TestRepo, xmlOf } from "./support/fixtures";

const CLAS_XML = (name: string) =>
  xmlOf(
    "LCL_OBJECT_CLAS",
    `<VSEOCLASS><CLSNAME>${name}</CLSNAME><DESCRIPT>Class ${name}</DESCRIPT></VSEOCLASS>`,
  );
const FUGR_XML = (fms: Array<{ name: string; param: string }>) =>
  xmlOf(
    "LCL_OBJECT_FUGR",
    `<AREAT>Pricing</AREAT><FUNCTIONS>${fms
      .map(
        (f) =>
          `<item><FUNCNAME>${f.name}</FUNCNAME><IMPORT><RSIMP><PARAMETER>${f.param}</PARAMETER><TYP>STRING</TYP></RSIMP></IMPORT></item>`,
      )
      .join("")}</FUNCTIONS>`,
  );
const TABL_XML = xmlOf(
  "LCL_OBJECT_TABL",
  `<DD02V><TABNAME>ZPRICE</TABNAME><TABCLASS>TRANSP</TABCLASS><DDTEXT>Prices</DDTEXT></DD02V>
   <DD03P_TABLE><DD03P><FIELDNAME>ID</FIELDNAME><KEYFLAG>X</KEYFLAG><DATATYPE>CHAR</DATATYPE><LENG>000010</LENG></DD03P></DD03P_TABLE>`,
);

/** These spawn a few dozen git processes: slow on Windows while other packages test in parallel. */
const GIT_HEAVY = 60_000;

describe("git log parsing", () => {
  it("reads commits, parents and raw changes", () => {
    const out =
      "\x1eaaa\x1f\x1fAna\x1f2026-01-01T00:00:00Z\x1f2026-01-01T00:00:01Z\x1finit\n\nbody\x1d\n" +
      ":000000 100644 0000000000000000000000000000000000000000 1111111111111111111111111111111111111111 A\tsrc/a.clas.abap\n" +
      "\x1ebbb\x1faaa ccc\x1fBo\x1f2026-01-02T00:00:00Z\x1f2026-01-02T00:00:00Z\x1fMerge pull request #7\x1d\n" +
      ":100644 100644 1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 M\tsrc/a.clas.abap\n" +
      ":100644 000000 3333333333333333333333333333333333333333 0000000000000000000000000000000000000000 D\tsrc/b.intf.abap\n";
    const commits = parseLog(out);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({ sha: "aaa", parents: [], author: "Ana", message: "init\n\nbody" });
    expect(commits[0]?.changes).toEqual([{ status: "A", path: "src/a.clas.abap", blob: "1".repeat(40) }]);
    expect(commits[1]?.parents).toEqual(["aaa", "ccc"]);
    expect(commits[1]?.changes.map((c) => c.status)).toEqual(["M", "D"]);
  });
});

describe("transport attributes", () => {
  it("derives users, tickets and descriptions from commits", () => {
    expect(userOf("Lars Hvam")).toBe("LARSHVAM");
    expect(userOf("José Müller-Lüdenscheidt")).toBe("JOSEMULLERLU");
    expect(userOf("!!!")).toBe("UNKNOWN");
    expect(ticketOf("Fix pricing (#1234)")).toBe("GH-1234");
    expect(ticketOf("Merge pull request #77 from a/b\n\nTitle")).toBe("GH-77");
    expect(ticketOf("Fix\n\ncloses #5")).toBe("GH-5");
    expect(ticketOf("no reference")).toBeUndefined();
    expect(descriptionOf("short\nbody")).toBe("short");
    expect(descriptionOf("x".repeat(80))).toBe(`${"x".repeat(59)}…`);
  });
});

describe("history replay", () => {
  const repo = new TestRepo();
  let h: RepoHistory;
  const sha: Record<string, string> = {};

  beforeAll(async () => {
    repo.write(".abapgit.xml", DOT_ABAPGIT).write("README.md", "docs");
    sha.c0 = repo.commit("Docs only");
    repo
      .write("src/package.devc.xml", xmlOf("LCL_OBJECT_DEVC", "<DEVC><CTEXT>Root</CTEXT></DEVC>"))
      .write(
        "src/zcl_a.clas.abap",
        "CLASS zcl_a DEFINITION PUBLIC. ENDCLASS. CLASS zcl_a IMPLEMENTATION. ENDCLASS.",
      )
      .write("src/zcl_a.clas.xml", CLAS_XML("ZCL_A"))
      .write("src/ddic/zprice.tabl.xml", TABL_XML);
    sha.c1 = repo.commit("Create class and table (#1)", "Ana Dev");
    repo.tag("v1.0.0");
    repo
      .write("src/zcl_a.clas.locals_imp.abap", "* local helpers")
      .write("src/fm/zpricing.fugr.xml", FUGR_XML([{ name: "Z_GET_PRICE", param: "IV_ID" }]))
      .write("src/fm/zpricing.fugr.lzpricingtop.abap", "FUNCTION-POOL zpricing.")
      .write("src/fm/zpricing.fugr.saplzpricing.abap", "INCLUDE lzpricingtop.")
      .write("src/fm/zpricing.fugr.z_get_price.abap", "FUNCTION z_get_price.\nENDFUNCTION.");
    sha.c2 = repo.commit("Add pricing function (#2)", "Bo Dev");
    repo.tag("v1.1.0");
    // Only the signature changes: the function module gets a new version, its source does not change.
    repo.write("src/fm/zpricing.fugr.xml", FUGR_XML([{ name: "Z_GET_PRICE", param: "IV_KEY" }]));
    sha.c3 = repo.commit("Rename parameter (#3)");
    repo.tag("v1.2.0");
    repo.remove("src/zcl_a.clas.abap").remove("src/zcl_a.clas.xml").remove("src/zcl_a.clas.locals_imp.abap");
    sha.c4 = repo.commit("Delete class (#4)");
    repo.write(
      "src/zcl_a.clas.abap",
      "CLASS zcl_a DEFINITION PUBLIC. ENDCLASS. CLASS zcl_a IMPLEMENTATION. ENDCLASS.",
    );
    repo.write("src/zcl_a.clas.xml", CLAS_XML("ZCL_A"));
    sha.c5 = repo.commit("Restore class (#5)");
    // A branch merged without fast-forward: one change against the first parent.
    repo.git("checkout", "-q", "-b", "feature");
    repo.write("src/ddic/zprice.tabl.xml", TABL_XML.replace("Prices", "Price table"));
    repo.commit("Describe table");
    repo.write(
      "src/zcl_b.clas.abap",
      "CLASS zcl_b DEFINITION PUBLIC. ENDCLASS. CLASS zcl_b IMPLEMENTATION. ENDCLASS.",
    );
    repo.commit("Add class B");
    repo.git("checkout", "-q", "main");
    repo.git("merge", "-q", "--no-ff", "-m", "Merge pull request #6 from x/feature", "feature");
    sha.c6 = repo.git("rev-parse", "HEAD").trim();
    h = await replayRepo(repo.dir, { repo: "demo", rootPackage: "ZDEMO" });
  }, GIT_HEAVY);
  afterAll(() => repo.cleanup());

  it("turns each first-parent commit with object changes into one change", () => {
    expect(h.commits.map((c) => c.sha)).toEqual([sha.c1, sha.c2, sha.c3, sha.c4, sha.c5, sha.c6]);
    expect(h.stats.commitsWithoutObjects).toBe(0);
    expect(h.stats.mainlineCommits).toBe(7);
    expect(h.commits[0]?.items).toEqual([
      { key: "CLAS:ZCL_A", v: 1, op: "modify" },
      { key: "DEVC:ZDEMO", v: 1, op: "modify" },
      { key: "TABL:ZPRICE", v: 1, op: "modify" },
    ]);
  });

  it("versions objects by the blobs of their files", () => {
    const clas = h.objects.find((o) => o.key === "CLAS:ZCL_A");
    expect(clas?.versions.map((v) => [v.v, Object.keys(v.blobs), v.deleted ?? false])).toEqual([
      [1, ["zcl_a.clas.abap", "zcl_a.clas.xml"], false],
      [2, ["zcl_a.clas.abap", "zcl_a.clas.locals_imp.abap", "zcl_a.clas.xml"], false],
      [3, [], true],
      [4, ["zcl_a.clas.abap", "zcl_a.clas.xml"], false],
    ]);
    expect(h.commits[3]?.items).toEqual([{ key: "CLAS:ZCL_A", v: 3, op: "delete" }]);
    expect(h.objects.find((o) => o.key === "TABL:ZPRICE")?.package).toBe("ZDEMO_DDIC");
  });

  it("splits function groups and versions a function module when only its signature changes", () => {
    const fm = h.objects.find((o) => o.key === "FUNC:Z_GET_PRICE");
    expect(fm?.package).toBe("ZDEMO_FM");
    expect(fm?.versions.map((v) => v.attrs?.params?.[0]?.name)).toEqual(["IV_ID", "IV_KEY"]);
    expect(fm?.versions[0]?.blobs).toEqual(fm?.versions[1]?.blobs);
    expect(fm?.versions[0]?.attrs?.group).toBe("ZPRICING");
    expect(h.commits[2]?.items).toEqual([
      { key: "FUGR:ZPRICING", v: 2, op: "modify" },
      { key: "FUNC:Z_GET_PRICE", v: 2, op: "modify" },
    ]);
    expect(Object.keys(h.objects.find((o) => o.key === "FUGR:ZPRICING")?.versions[0]?.blobs ?? {})).toEqual([
      "zpricing.fugr.lzpricingtop.abap",
      "zpricing.fugr.saplzpricing.abap",
      "zpricing.fugr.xml",
    ]);
  });

  it("diffs a merge against its first parent", () => {
    expect(h.commits[5]?.message).toBe("Merge pull request #6 from x/feature");
    expect(h.commits[5]?.items).toEqual([
      { key: "CLAS:ZCL_B", v: 1, op: "modify" },
      { key: "TABL:ZPRICE", v: 2, op: "modify" },
    ]);
  });

  it("uses tags on the first-parent line as release points", () => {
    expect(h.releases.map((r) => [r.name, r.synthetic])).toEqual([
      ["v1.0.0", false],
      ["v1.1.0", false],
      ["v1.2.0", false],
    ]);
  });

  it("picks synthetic release points when there are too few tags", async () => {
    const few = await replayRepo(repo.dir, {
      repo: "demo",
      rootPackage: "ZDEMO",
      minTags: 5,
      releaseEvery: 2,
    });
    expect(few.releases.map((r) => [r.name, r.commit, r.synthetic])).toEqual([
      ["R1", sha.c2, true],
      ["R2", sha.c4, true],
      ["R3", sha.c6, true],
    ]);
  });

  it("builds a landscape: DEV at HEAD, QAS at release N-1, PRD at N-2", () => {
    const L = buildLandscape([h]);
    expect(L.transports.map((t) => t.id)).toEqual([
      "K4DK910001",
      "K4DK910002",
      "K4DK910003",
      "K4DK910004",
      "K4DK910005",
      "K4DK910006",
    ]);
    const [t1, t2, t3, t4] = L.transports;
    expect(t1).toMatchObject({
      description: "Create class and table (#1)",
      ticket: "GH-1",
      author: "ANADEV",
      status: "released",
      sourceSystem: "K4D",
      attributes: { repo: "demo", commit: sha.c1, authorName: "Ana Dev" },
    });
    // v1.0.0 holds c1, v1.1.0 c2, v1.2.0 (release N) c3: QAS has up to v1.1.0, PRD up to v1.0.0.
    expect(Object.keys(t1?.imported ?? {}).sort()).toEqual(["K4P", "K4Q"]);
    expect(Object.keys(t2?.imported ?? {})).toEqual(["K4Q"]);
    expect(t3?.imported).toEqual({});
    expect(t4?.imported).toEqual({});
    expect(t1?.imported.K4P?.at).toBe(t2?.imported.K4Q?.at);
    expect(L.state.K4D?.objects).toMatchObject({ "CLAS:ZCL_A": 4, "CLAS:ZCL_B": 1, "FUNC:Z_GET_PRICE": 2 });
    const base: Landscape = {
      systems: [],
      objects: [],
      transports: [],
      state: { K4D: { all: 1, objects: {}, customizing: [] }, K4Q: { all: 1, objects: {}, customizing: [] } },
      config: {},
    };
    const merged = mergeInto(base, L);
    expect(deriveActive(merged, "K4Q")).toEqual(
      new Map([
        ["CLAS:ZCL_A", 2],
        ["DEVC:ZDEMO", 1],
        ["TABL:ZPRICE", 1],
        ["FUGR:ZPRICING", 1],
        ["FUNC:Z_GET_PRICE", 1],
      ]),
    );
    expect(() => mergeInto(merged, L)).toThrow(/clashes/);
  });

  it("loads the files, DDIC definition and attributes of the versions a review needs", async () => {
    const L = mergeInto(
      {
        systems: [],
        objects: [],
        transports: [],
        state: { K4D: { objects: {}, customizing: [] }, K4Q: { objects: {}, customizing: [] } },
        config: {},
      },
      buildLandscape([h]),
    );
    const wanted = reviewVersions(L, "K4Q");
    const n = await hydrate(L, { demo: repo.dir }, wanted);
    expect(n).toBeGreaterThan(5);
    const tabl = L.objects.find((o) => o.key === "TABL:ZPRICE");
    expect(tabl?.versions[0]?.ddic).toEqual({
      kind: "table",
      tabclass: "TRANSP",
      deliveryClass: undefined,
      fields: [{ name: "ID", type: "CHAR", length: 10, key: true }],
    });
    expect(tabl?.versions[1]?.attrs?.description).toBe("Price table");
    const clas = L.objects.find((o) => o.key === "CLAS:ZCL_A");
    expect(clas?.versions[1]?.files?.["zcl_a.clas.locals_imp.abap"]).toBe("* local helpers");
    expect(clas?.versions[1]?.files?.["zcl_a.clas.xml"]?.startsWith("<?xml")).toBe(true);
    expect(clas?.versions[2]?.files).toBeUndefined();
    const fm = L.objects.find((o) => o.key === "FUNC:Z_GET_PRICE");
    expect(fm?.versions[1]?.attrs).toMatchObject({ group: "ZPRICING", params: [{ name: "IV_KEY" }] });
    // Loading twice does nothing.
    expect(await hydrate(L, { demo: repo.dir }, wanted)).toBe(0);
  });
});

describe("moves between folders", () => {
  const repo = new TestRepo();
  afterAll(() => repo.cleanup());

  it(
    "keeps an object's files when a commit moves it to a folder that sorts first",
    async () => {
      const source = "CLASS zcl_m DEFINITION PUBLIC. ENDCLASS. CLASS zcl_m IMPLEMENTATION. ENDCLASS.";
      repo
        .write(".abapgit.xml", DOT_ABAPGIT)
        .write("src/zz/zcl_m.clas.abap", source)
        .write("src/zz/zcl_m.clas.xml", CLAS_XML("ZCL_M"));
      repo.commit("Create class");
      // git lists the move's add (src/aa/...) before its delete (src/zz/...).
      repo.git("mv", "src/zz", "src/aa");
      repo.commit("Move to another package");
      const h = await replayRepo(repo.dir, { repo: "demo", rootPackage: "ZDEMO" });
      const o = h.objects.find((x) => x.key === "CLAS:ZCL_M");
      expect(o?.versions.map((v) => [v.v, v.deleted ?? false, Object.keys(v.blobs)])).toEqual([
        [1, false, ["zcl_m.clas.abap", "zcl_m.clas.xml"]],
      ]);
      expect(o?.package).toBe("ZDEMO_AA");
      // The move changes no content: it is not a transport.
      expect(h.commits.map((c) => c.message.trim())).toEqual(["Create class"]);
    },
    GIT_HEAVY,
  );
});

describe("binary MIME data", () => {
  const repo = new TestRepo();
  afterAll(() => repo.cleanup());

  it("tells text from binary, also when a character is cut at the 8 KB boundary", () => {
    expect(isBinary(Buffer.from("plain ABAP source"))).toBe(false);
    expect(isBinary(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))).toBe(true);
    expect(isBinary(Buffer.from([0x47, 0x49, 0x46, 0xff, 0xfe, 0x41]))).toBe(true);
    // 8,191 ASCII bytes and a 3-byte character across the boundary.
    expect(isBinary(Buffer.concat([Buffer.alloc(8191, 0x61), Buffer.from("€ more")]))).toBe(false);
  });

  it(
    "leaves binary files out of a version's files and lists them",
    async () => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
      repo
        .write(".abapgit.xml", DOT_ABAPGIT)
        .write("src/zlogo.w3mi.xml", xmlOf("LCL_OBJECT_W3MI", "<NAME>ZLOGO</NAME>"))
        .write("src/zlogo.w3mi.data.png", png)
        .write("src/zstyle.w3mi.xml", xmlOf("LCL_OBJECT_W3MI", "<NAME>ZSTYLE</NAME>"))
        .write("src/zstyle.w3mi.data.css", "body { color: #333; }");
      repo.commit("Add MIME objects");
      const h = await replayRepo(repo.dir, { repo: "mime", rootPackage: "ZDEMO" });
      const L = buildLandscape([h]);
      expect(
        await hydrate(L, { mime: repo.dir }, [
          ["W3MI:ZLOGO", 1],
          ["W3MI:ZSTYLE", 1],
        ]),
      ).toBe(2);
      const logo = L.objects.find((o) => o.key === "W3MI:ZLOGO")?.versions[0];
      expect(Object.keys(logo?.files ?? {})).toEqual(["zlogo.w3mi.xml"]);
      expect(logo?.meta?.binary).toEqual(["zlogo.w3mi.data.png"]);
      const style = L.objects.find((o) => o.key === "W3MI:ZSTYLE")?.versions[0];
      expect(style?.files?.["zstyle.w3mi.data.css"]).toBe("body { color: #333; }");
      expect(style?.meta?.binary).toBeUndefined();
    },
    GIT_HEAVY,
  );
});
