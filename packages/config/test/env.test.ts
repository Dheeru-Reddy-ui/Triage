import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EnvError, loadEnv, presentProviderKeys } from "../src/env";
import { PORTS } from "../src/ports";

const key = () => randomBytes(32).toString("base64");

describe("loadEnv", () => {
  it("fails at startup with every problem listed", () => {
    try {
      loadEnv("api", {});
      expect.unreachable("loadEnv should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      const message = (err as EnvError).message;
      expect(message).toMatch(/DATABASE_URL/);
      expect(message).toMatch(/TRIAGE_MASTER_KEY/);
      expect(message).toMatch(/AUTH_SECRET/);
    }
  });

  it("rejects keys that don't decode to 32 bytes", () => {
    expect(() =>
      loadEnv("worker", {
        DATABASE_URL: "postgres://x",
        TRIAGE_MASTER_KEY: Buffer.from("short").toString("base64"),
        TRIAGE_SIGNING_SEED: key(),
      }),
    ).toThrow(/exactly 32 bytes/);
  });

  it("applies defaults and treats blank provider keys as absent", () => {
    const env = loadEnv("api", {
      DATABASE_URL: "postgres://localhost:5440/triage",
      TRIAGE_MASTER_KEY: key(),
      TRIAGE_SIGNING_SEED: key(),
      AUTH_SECRET: "x".repeat(32),
      GROQ_API_KEY: "   ",
      NVIDIA_API_KEY: "nvapi-test",
    });
    expect(env.API_PORT).toBe(8040);
    expect(env.TEMPORAL_ADDRESS).toBe("localhost:7240");
    expect(env.TRIAGE_AI_MODE).toBe("auto");
    expect(env.GROQ_API_KEY).toBeUndefined();
    expect(presentProviderKeys(env)).toEqual(["NVIDIA_API_KEY"]);
  });

  it("keeps the evals runner usable with no database and no keys", () => {
    const env = loadEnv("evals", {});
    expect(env.DATABASE_URL).toBeUndefined();
    expect(presentProviderKeys(env)).toEqual([]);
  });
});

describe("ports", () => {
  it("are unique", () => {
    const values = Object.values(PORTS);
    expect(new Set(values).size).toBe(values.length);
  });
});
