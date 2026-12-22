import { describe, expect, it } from "vitest";
import { API_VERSION, createApp } from "../src/app";

describe("api skeleton", () => {
  const app = createApp({ aiMode: "offline" });

  it("answers the health check", async () => {
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", service: "api" });
  });

  it("reports metadata", async () => {
    const res = await app.request("/v1/meta");
    expect(await res.json()).toEqual({
      name: "TRiage",
      version: API_VERSION,
      aiMode: "offline",
      docs: "/openapi.json",
      signIn: { github: false, google: false, passwordReset: false },
    });
  });

  it("publishes an OpenAPI 3.1 document that lists its routes", async () => {
    const doc = (await (await app.request("/openapi.json")).json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths).sort()).toEqual(["/healthz", "/v1/meta"]);
  });

  it("returns 404 for unknown routes", async () => {
    expect((await app.request("/v1/nope")).status).toBe(404);
  });
});

describe("eval report", () => {
  it("serves the latest published report, read on every request", async () => {
    let report: Record<string, unknown> | undefined;
    const app = createApp({ evals: () => report });
    expect(await (await app.request("/v1/evals/latest")).json()).toEqual({
      error: "no eval report published yet",
    });
    report = { generatedAt: "2026-12-16T00:00:00.000Z", targets: [] };
    const res = await app.request("/v1/evals/latest");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(report);
  });
});
