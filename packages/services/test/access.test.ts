import { describe, expect, it } from "vitest";
import { isScope, permissionsOf, ROLES, TOKEN_SCOPES } from "../src/access";
import { DEMO, nextUtcMidnight, PLANS, utcDayStart } from "../src/plans";
import { SlidingWindowLimiter } from "../src/ratelimit";
import { base32, hashToken, mintToken, parseToken, unbase32 } from "../src/tokens";

describe("roles", () => {
  it("gives each persona what their job needs, and no more", () => {
    const can = (role: string, p: string) => permissionsOf(role).has(p as never);
    expect(can("developer", "reviews:write")).toBe(true);
    expect(can("developer", "keys:manage")).toBe(false);
    expect(can("developer", "releases:approve")).toBe(false);
    expect(can("cab", "releases:approve")).toBe(true);
    expect(can("cab", "reviews:write")).toBe(false);
    expect(can("qa", "tests:write")).toBe(true);
    expect(can("auditor", "audit:read")).toBe(true);
    expect([...permissionsOf("auditor")].every((p) => p.endsWith(":read"))).toBe(true);
    expect(can("release_manager", "releases:deploy")).toBe(true);
    expect(can("release_manager", "releases:approve")).toBe(false);
    expect(can("admin", "keys:manage")).toBe(true);
    expect(permissionsOf("owner").size).toBe(0);
  });

  it("lets admins grant every token scope, and keeps management out of tokens", () => {
    for (const s of TOKEN_SCOPES) expect(permissionsOf("admin").has(s)).toBe(true);
    expect(isScope("tokens:manage")).toBe(false);
    expect(isScope("keys:manage")).toBe(false);
    expect(isScope("releases:approve")).toBe(false);
    expect(ROLES).toHaveLength(6);
  });
});

describe("plans", () => {
  it("matches B.4 and D.8", () => {
    expect(PLANS.free.seats).toBe(3);
    expect(PLANS.free.sharedAiReviewsPerDay).toBe(20);
    expect(PLANS.team.seats).toBeNull();
    expect(PLANS.enterprise.features).toContain("rekor");
    expect(PLANS.free.features).toHaveLength(0);
    expect(DEMO).toEqual({ aiReviewsPerDay: 3, ttlHours: 24 });
  });

  it("resets quotas at UTC midnight", () => {
    const t = new Date("2026-12-16T23:59:59.000Z");
    expect(utcDayStart(t).toISOString()).toBe("2026-12-16T00:00:00.000Z");
    expect(nextUtcMidnight(t).toISOString()).toBe("2026-12-17T00:00:00.000Z");
  });
});

describe("sliding-window limiter", () => {
  it("allows the limit, refuses the next, and says when to retry", () => {
    let now = 120_000;
    const rl = new SlidingWindowLimiter(() => now);
    for (let i = 0; i < 3; i++) expect(rl.hit("k", 3).ok).toBe(true);
    const no = rl.hit("k", 3);
    expect(no.ok).toBe(false);
    expect(no.remaining).toBe(0);
    expect(no.retryAfterMs).toBe(60_000);
    now += 59_999;
    expect(rl.hit("k", 3).ok).toBe(false);
  });

  it("weighs the previous window, so a burst at the boundary can't double the rate", () => {
    let now = 60_000 + 50_000; // late in a window
    const rl = new SlidingWindowLimiter(() => now);
    for (let i = 0; i < 10; i++) expect(rl.hit("k", 10).ok).toBe(true);
    now = 120_000 + 1_000; // just after the boundary: the previous 10 still weigh about 9.8
    expect(rl.hit("k", 10).ok).toBe(false);
    now = 120_000 + 30_000; // halfway: they weigh 5
    let ok = 0;
    while (rl.hit("k", 10).ok) ok++;
    expect(ok).toBe(5);
    expect(rl.hit("other", 10).ok).toBe(true);
  });

  it("forgets windows older than one step", () => {
    let now = 0;
    const rl = new SlidingWindowLimiter(() => now);
    for (let i = 0; i < 5; i++) rl.hit("k", 5);
    now = 180_000;
    expect(rl.hit("k", 5).remaining).toBe(4);
  });
});

describe("token format", () => {
  it("carries the workspace and 32 random bytes", () => {
    const ws = "0b9c2d4e-1f30-4a5b-8c6d-7e8f9a0b1c2d";
    const { token, hash, prefix } = mintToken(ws);
    expect(token).toMatch(/^trg_live_[a-z2-7]{26}_[A-Za-z0-9_-]{43}$/);
    expect(parseToken(token)).toEqual({ workspaceId: ws });
    expect(hash).toBe(hashToken(token));
    expect(hash).toHaveLength(64);
    expect(prefix).toBe(`trg_live_…${token.slice(-4)}`);
    expect(mintToken(ws).token).not.toBe(token);
  });

  it("rejects anything else", () => {
    for (const t of [
      "",
      "trg_live_",
      "Bearer x",
      "trg_test_aaaaaaaaaaaaaaaaaaaaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    ])
      expect(parseToken(t)).toBeUndefined();
  });

  it("round-trips base32", () => {
    const b = Buffer.from("00ff10203040506070809a0b0c0d0e0f", "hex");
    expect(unbase32(base32(b))).toEqual(b);
  });
});
