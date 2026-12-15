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
