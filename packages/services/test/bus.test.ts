import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { event, MemoryBus, parseEvent, ValkeyBus, type WorkspaceEvent } from "../src/bus";

/** Just enough of the RESP protocol for pub/sub: SUBSCRIBE, UNSUBSCRIBE, PUBLISH, QUIT. */
function fakeValkey(): Promise<{ url: string; server: Server; subscribers: (ch: string) => number }> {
  const subs = new Map<string, Set<Socket>>();
  const bulk = (s: string) => `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
  const parse = (buf: Buffer): { args: string[]; used: number } | undefined => {
    const text = buf.toString("utf8");
    if (!text.startsWith("*")) return undefined;
    let at = text.indexOf("\r\n");
    if (at < 0) return undefined;
    const n = Number(text.slice(1, at));
    at += 2;
    const args: string[] = [];
    for (let i = 0; i < n; i++) {
      const end = text.indexOf("\r\n", at);
      if (end < 0) return undefined;
      const len = Number(text.slice(at + 1, end));
      const start = end + 2;
      if (Buffer.byteLength(text.slice(start)) < len + 2) return undefined;
      args.push(text.slice(start, start + len));
      at = start + len + 2;
    }
    return { args, used: Buffer.byteLength(text.slice(0, at)) };
  };
  const server = createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (let cmd = parse(buf); cmd; cmd = parse(buf)) {
        buf = buf.subarray(cmd.used);
        const [name = "", ...rest] = cmd.args;
        switch (name.toUpperCase()) {
          case "SUBSCRIBE":
            for (const ch of rest) {
              const set = subs.get(ch) ?? new Set<Socket>();
              set.add(sock);
              subs.set(ch, set);
              sock.write(`*3\r\n${bulk("subscribe")}${bulk(ch)}:1\r\n`);
            }
            break;
          case "UNSUBSCRIBE":
            for (const ch of rest) {
              subs.get(ch)?.delete(sock);
              sock.write(`*3\r\n${bulk("unsubscribe")}${bulk(ch)}:0\r\n`);
            }
            break;
          case "PUBLISH": {
            const [ch = "", msg = ""] = rest;
            const to = [...(subs.get(ch) ?? [])];
            for (const s of to) s.write(`*3\r\n${bulk("message")}${bulk(ch)}${bulk(msg)}`);
            sock.write(`:${to.length}\r\n`);
            break;
          }
          case "QUIT":
            sock.end("+OK\r\n");
            break;
          default:
            sock.write("+OK\r\n");
        }
      }
    });
    sock.on("error", () => {});
    sock.on("close", () => {
      for (const s of subs.values()) s.delete(sock);
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      resolve({ url: `redis://127.0.0.1:${port}`, server, subscribers: (ch) => subs.get(ch)?.size ?? 0 });
    }),
  );
}

async function until(test: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  // Last opened, first closed: the clients quit before the fake server stops.
  for (const c of closers.splice(0).reverse()) await c();
});

describe("the memory bus", () => {
  it("delivers a workspace's events to its listeners only, and stops when they leave", async () => {
    const bus = new MemoryBus();
    const a: WorkspaceEvent[] = [];
    const b: WorkspaceEvent[] = [];
    const stopA = bus.subscribe("ws-a", (e) => a.push(e));
    bus.subscribe("ws-b", (e) => b.push(e));
    bus.subscribe("ws-a", () => {
      throw new Error("a broken stream");
    });
    await bus.publish(event("review.completed", "ws-a", { change: "K4DK900231", decision: "BLOCK" }));
    expect(a.map((e) => e.data?.decision)).toEqual(["BLOCK"]);
    expect(b).toEqual([]);
    stopA();
    await bus.publish(event("tokens.changed", "ws-a"));
    expect(a).toHaveLength(1);
  });
});

describe("events from Valkey", () => {
  it("are dropped when malformed, of an unknown type or for another workspace", () => {
    const ok = JSON.stringify(event("keys.changed", "ws-a"));
    expect(parseEvent("triage:events:ws-a", ok)?.type).toBe("keys.changed");
    expect(parseEvent("triage:events:ws-b", ok)).toBeUndefined();
    expect(parseEvent("other:ws-a", ok)).toBeUndefined();
    expect(parseEvent("triage:events:ws-a", "{not json")).toBeUndefined();
    expect(
      parseEvent(
        "triage:events:ws-a",
        JSON.stringify({ ...event("keys.changed", "ws-a"), type: "drop.tables" }),
      ),
    ).toBeUndefined();
  });

  it("reach every replica's listeners through pub/sub, one channel per workspace", async () => {
    const fake = await fakeValkey();
    closers.push(() => new Promise((r) => fake.server.close(() => r())));
    const one = new ValkeyBus(fake.url);
    const two = new ValkeyBus(fake.url);
    closers.push(
      () => one.close(),
      () => two.close(),
    );
    const got: string[] = [];
    const other: string[] = [];
    const stop = two.subscribe("ws-a", (e) => got.push(`${e.type}:${e.data?.change ?? ""}`));
    two.subscribe("ws-b", (e) => other.push(e.type));
    await until(() => fake.subscribers("triage:events:ws-a") === 1);
    await one.publish(event("review.completed", "ws-a", { change: "K4DK900231" }));
    await until(() => got.length === 1);
    expect(got).toEqual(["review.completed:K4DK900231"]);
    expect(other).toEqual([]);
    stop();
    await until(() => fake.subscribers("triage:events:ws-a") === 0);
    await one.publish(event("review.completed", "ws-a", { change: "K4DK900224" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(got).toHaveLength(1);
  });
});
