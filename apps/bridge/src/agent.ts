import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { type Reader, readChange, runChecks } from "./adt.js";
import { maxFrame, type Report, report, type Scope } from "./protocol.js";

export function endpoint(input: string) {
  const url = new URL(input);
  if (url.protocol !== "wss:" && !(url.protocol === "ws:" && url.hostname === "127.0.0.1"))
    throw Error("Require TLS");
  if (url.pathname !== "/bridge/connect" || url.username || url.password || url.search || url.hash)
    throw Error("Invalid bridge URL");
  return url;
}

export function connect(url: URL, token: string) {
  const socket = new WebSocket(endpoint(url.href), {
    headers: { authorization: "Bearer " + token },
    followRedirects: false,
    maxPayload: 8192,
    perMessageDeflate: false,
    handshakeTimeout: 10000,
  });
  socket.on("error", () => socket.terminate());
  return socket;
}

export function exchange(socket: WebSocket, data: { type: "ping" } | Report) {
  const payload = JSON.stringify(data);
  if (Buffer.byteLength(payload) > maxFrame) throw Error("Frame too large");
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.terminate();
      finish(false);
    }, 30000);
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      socket.off("message", message);
      socket.off("close", closed);
      if (ok) resolve();
      else reject(Error("Bridge rejected frame"));
    };
    const closed = () => finish(false);
    const message = (raw: WebSocket.RawData) => {
      try {
        const reply = JSON.parse(raw.toString());
        finish(reply.type === "ack" && reply.for === data.type);
      } catch {
        finish(false);
      }
    };
    socket.once("close", closed);
    socket.once("message", message);
    if (socket.readyState !== WebSocket.OPEN) return finish(false);
    socket.send(payload);
  });
}

class Disconnected extends Error {}

/** Keeps the session alive through a long scan: the heartbeat gets its turn before each SAP call. */
function paced(client: Reader, heartbeat: () => Promise<void>): Reader {
  return new Proxy(client, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        await heartbeat();
        return value.apply(target, args);
      };
    },
  });
}

export async function poll(
  client: Reader,
  settings: Scope & { qa: Report["qa"]; prod: Report["prod"]; variant: string },
  seen: Map<string, string>,
  publish: (r: Report) => Promise<void>,
  heartbeat?: () => Promise<void>,
) {
  const beat = async () => {
    await heartbeat?.().catch(() => {
      throw new Disconnected();
    });
  };
  const sap = paced(client, beat);
  for (const id of settings.transports) {
    await beat();
    let change: Awaited<ReturnType<typeof readChange>>, fingerprint: string, frame: Report;
    try {
      change = await readChange(sap, settings, id);
      fingerprint = createHash("sha256")
        .update(JSON.stringify({ ...change, observedAt: null, qa: settings.qa, prod: settings.prod }))
        .digest("hex");
      if (seen.get(id) === fingerprint) continue;
      const checks = await runChecks(sap, change.sources, settings.variant);
      // Do not attach check evidence to a transport edited while ATC or Unit was running.
      const verified = await readChange(sap, settings, id);
      if (
        JSON.stringify({ ...verified, observedAt: null }) !== JSON.stringify({ ...change, observedAt: null })
      )
        throw Error("Source changed during checks");
      // The API refuses old observations, and the checks can take minutes: send the time of the second read.
      frame = report.parse({ ...verified, checks, qa: settings.qa, prod: settings.prod });
      if (Buffer.byteLength(JSON.stringify(frame)) > maxFrame) throw Error("Frame too large");
    } catch (e) {
      if (e instanceof Disconnected) throw e;
      console.error("ADT read or validation failed for", id);
      continue;
    }
    await publish(frame);
    seen.set(id, fingerprint);
  }
}

export async function monitor(
  client: Reader,
  settings: Parameters<typeof poll>[1],
  url: URL,
  token: string,
  signal: AbortSignal,
) {
  const seen = new Map<string, string>();
  let delay = 1000;
  while (!signal.aborted) {
    const socket = connect(url, token);
    const stop = () => socket.terminate();
    signal.addEventListener("abort", stop, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("close", () => reject(Error("Connection closed")));
      });
      while (!signal.aborted && socket.readyState === WebSocket.OPEN) {
        await exchange(socket, { type: "ping" });
        delay = 1000;
        let last = Date.now();
        await poll(
          client,
          settings,
          seen,
          (r) => exchange(socket, r),
          async () => {
            if (signal.aborted || socket.readyState !== WebSocket.OPEN) throw Error("Disconnected");
            if (Date.now() - last > 25000) {
              await exchange(socket, { type: "ping" });
              last = Date.now();
            }
          },
        );
        await sleep(10000, undefined, { signal });
      }
    } catch {
      if (!signal.aborted) console.error("Bridge disconnected, retrying");
    } finally {
      signal.removeEventListener("abort", stop);
      socket.terminate();
    }
    await sleep(delay + Math.random() * 500, undefined, { signal }).catch(() => {});
    delay = Math.min(60000, delay * 2);
  }
}
