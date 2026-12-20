import { schema } from "@triage/db";
import { demoLandscape, INTEGRATION_CHANGE, MTA_CHANGE } from "@triage/evals/demo";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, harness, type Session } from "./helpers";

/**
 * The Integration Suite and BTP routes (P11) on the demo landscape: the 1:15 beat end to end. The
 * hero's business change ships an iFlow whose PRD values point at the QA host with payload logging on.
 * Two CPI rules block it, and the fix goes through the parameter manager.
 */

const landscape = demoLandscape();
const IFLOW = "Pricing_Replication";
const PRD_ENDPOINT = "https://pricing.kestrel.internal/api/prices";

type Detail = {
  version: string;
  target: string;
  change?: { id: string };
  review?: {
    decision: string;
    findings: Array<{ rule: string; severity: string; ref?: string; line?: number }>;
  };
  parameters: Array<{
    name: string;
    kind: string;
    cells: Array<{ system: string; value?: string; source: string; updatedByName?: string | null }>;
  }>;
  drift: Array<{ name: string; kind: string; environment: string }>;
};
type BusinessChange = {
  id: string;
  decision?: string;
  ready: boolean;
  members: Array<{
    change: string;
    decision?: string;
    item: { kind: string; ref: string; version?: string };
  }>;
};

describe("the integration routes", () => {
  let h: Harness;
  let lena: Session;
  let daniel: Session;

  beforeAll(async () => {
    h = await harness({
      reviews: { landscape: () => landscape, offlineReason: "no model provider is configured" },
    });
    lena = await h.t.signUp("lena@acme.test", "Lena Brandt");
    const { organizationId } = await h.t.createOrg(lena, "Acme Retail");
    daniel = await h.t.signUp("daniel@acme.test", "Daniel Roth");
    await h.t.db.insert(schema.members).values({ organizationId, userId: daniel.userId, role: "auditor" });
  }, 60_000);
  afterAll(async () => {
    await h?.t.close();
  });

  const detail = async (as = lena) => {
    const res = await h.req("GET", `/v1/integration/iflows/${IFLOW}?target=K4P`, { as });
    expect(res.status).toBe(200);
    return (await res.json()) as Detail;
  };
  const set = (key: string, value: string | null, as = lena) =>
    h.req("PUT", `/v1/integration/iflows/${IFLOW}/parameters?target=K4P`, {
      as,
      body: { system: "K4P", key, value },
    });

  it("lists the artifacts, what each stage runs, and the business change, for production", async () => {
    const res = await h.req("GET", "/v1/integration", { as: lena });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      target: string;
      artifacts: Array<{
        key: string;
        stages: Array<{ system: string; version?: string }>;
        changes: Array<{ id: string; decision?: string }>;
      }>;
      businessChanges: BusinessChange[];
    };
    expect(body.target).toBe("K4P");
    expect(body.artifacts.map((a) => a.key)).toEqual([
      "IFLW:Pricing_Replication",
      "MTAR:kestrel.pricing",
      "EDMX:PricingService",
      "EDMX:ZKST_PRICE_SRV",
    ]);
    expect(body.artifacts[0]?.changes).toEqual([
      expect.objectContaining({ id: INTEGRATION_CHANGE, decision: "BLOCK" }),
    ]);
    expect(body.artifacts[1]?.changes).toEqual([
      expect.objectContaining({ id: MTA_CHANGE, decision: "PASS" }),
    ]);
    expect(body.businessChanges.map((b) => [b.id, b.decision, b.ready])).toEqual([
      ["SD-1057", "BLOCK", false],
    ]);
  });

  it("shows the iFlow's two CPI findings for PRD, and where PRD's values come from", async () => {
    const d = await detail();
    expect([d.version, d.change?.id, d.target]).toEqual(["2.1.0", INTEGRATION_CHANGE, "K4P"]);
    expect(d.review?.decision).toBe("BLOCK");
    expect(d.review?.findings.map((f) => `${f.severity} ${f.rule}`)).toEqual([
      "BLOCK non_production_endpoint",
      "BLOCK payload_logging",
    ]);
    const endpoint = d.parameters.find((p) => p.name === "PricingEndpoint");
    expect(endpoint?.cells.find((c) => c.system === "K4P")).toMatchObject({
      source: "environment",
      value: "https://pricing-qa.kestrel.internal/api/prices",
    });
    expect(d.drift).toContainEqual(
      expect.objectContaining({ name: "PricingEndpoint", kind: "same_endpoint", environment: "K4P" }),
    );
  });

  it("refuses an auditor, a secret and a malformed value", async () => {
    expect((await set("PricingEndpoint", PRD_ENDPOINT, daniel)).status).toBe(403);
    const secret = await set("PricingCredential", "s3cret password!");
    expect(secret.status).toBe(400);
    expect(((await secret.json()) as { error: string }).error).toContain("never the secret itself");
    expect((await set("EnablePayloadLogging", "maybe")).status).toBe(400);
    expect((await set("NoSuchParameter", "x")).status).toBe(404);
    // Only the auditor's read is allowed.
    expect((await detail(daniel)).review?.decision).toBe("BLOCK");
  });

  it("fixes PRD's values through the parameter manager: the iFlow passes, and so would a review", async () => {
    expect((await set("PricingEndpoint", PRD_ENDPOINT)).status).toBe(200);
    const res = await set("EnablePayloadLogging", "false");
    expect(res.status).toBe(200);
    const d = (await res.json()) as Detail;
    expect(d.review).toMatchObject({ decision: "PASS", findings: [] });
    expect(
      d.parameters.find((p) => p.name === "PricingEndpoint")?.cells.find((c) => c.system === "K4P"),
    ).toMatchObject({ source: "manager", value: PRD_ENDPOINT, updatedByName: "Lena Brandt" });

    // A review of the iFlow package uses the manager's values, and no model.
    const review = await h.req("POST", "/v1/reviews", {
      as: lena,
      body: { change: INTEGRATION_CHANGE, target: "K4P" },
    });
    expect(review.status).toBe(200);
    const outcome = (await review.json()) as {
      decision: string;
      keySource: string;
      basis: string;
      gate: { findings: unknown[] };
    };
    expect(outcome).toMatchObject({ decision: "PASS", keySource: "none" });
    expect(outcome.basis).toContain("CPI and BTP rules");

    const bc = await h.req("GET", `/v1/changes/${INTEGRATION_CHANGE}/business-change?target=K4P`, {
      as: lena,
    });
    expect(bc.status).toBe(200);
    const body = (await bc.json()) as BusinessChange;
    expect(body.members.map((m) => `${m.change}:${m.item.kind}:${m.decision ?? "unreviewed"}`)).toEqual([
      "K4DK900231:transport:unreviewed",
      `${INTEGRATION_CHANGE}:cpi_package:PASS`,
      `${MTA_CHANGE}:mta_archive:PASS`,
    ]);
    expect([body.decision, body.ready]).toEqual([undefined, false]);
  });

  it("is ready once the hero transport is reviewed, and reports a change with no business change", async () => {
    expect(
      (await h.req("POST", "/v1/reviews", { as: lena, body: { change: "K4DK900231", target: "K4P" } }))
        .status,
    ).toBe(200);
    const list = (await (await h.req("GET", "/v1/business-changes?target=K4P", { as: lena })).json()) as {
      items: BusinessChange[];
    };
    // The hero transport itself still blocks in production.
    expect(list.items.map((b) => [b.id, b.decision, b.ready])).toEqual([["SD-1057", "BLOCK", false]]);
    expect(list.items[0]?.members.map((m) => m.decision)).toEqual(["BLOCK", "PASS", "PASS"]);
    expect((await h.req("GET", "/v1/changes/K4DK900240/business-change", { as: lena })).status).toBe(404);
    expect((await h.req("GET", "/v1/changes/NOPE/business-change", { as: lena })).status).toBe(404);
  });

  it("clears a value back to the tenant's, and lists a package's deploys (none yet)", async () => {
    expect((await set("EnablePayloadLogging", null)).status).toBe(200);
    expect((await detail()).review?.findings.map((f) => f.rule)).toEqual(["payload_logging"]);
    const hist = await h.req(
      "GET",
      "/v1/integration/artifacts/cpi_package/com.kestrel.pricing/history?from=2.0.3&to=2.1.0",
      {
        as: lena,
      },
    );
    expect(hist.status).toBe(200);
    expect(await hist.json()).toEqual({
      kind: "cpi_package",
      ref: "com.kestrel.pricing",
      deploys: [],
      diff: [{ key: "IFLW:Pricing_Replication", changes: [] }],
    });
  });
});
