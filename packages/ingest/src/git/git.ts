import { spawn } from "node:child_process";

/**
 * Network access is explicit: reads never fetch objects a partial clone lacks (GIT_NO_LAZY_FETCH),
 * so building a catalog works offline and fails loudly on a missing blob. Fetching passes
 * `{ network: true }`.
 */
export interface GitOptions {
  input?: string | undefined;
  network?: boolean | undefined;
}

/** Runs git in a repository and returns stdout. Paths are not quoted, so non-ASCII names come through. */
export function git(repo: string, args: string[], opts: GitOptions | string = {}): Promise<Buffer> {
  const o: GitOptions = typeof opts === "string" ? { input: opts } : opts;
  const input = o.input;
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(o.network ? {} : { GIT_NO_LAZY_FETCH: "1" }) };
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-C", repo, "-c", "core.quotePath=false", ...args], {
      windowsHide: true,
      env,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out));
      else
        reject(
          new Error(
            `git ${args.slice(0, 2).join(" ")} failed (${code}): ${Buffer.concat(err).toString("utf8").trim()}`,
          ),
        );
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

export async function gitText(repo: string, args: string[], opts: GitOptions = {}): Promise<string> {
  return (await git(repo, args, opts)).toString("utf8");
}

/**
 * Reads blobs by id with one `git cat-file --batch` per chunk. Missing ids are left out of the map.
 */
export async function readBlobs(
  repo: string,
  ids: Iterable<string>,
  chunk = 2000,
): Promise<Map<string, Buffer>> {
  const all = [...new Set(ids)];
  const out = new Map<string, Buffer>();
  for (let i = 0; i < all.length; i += chunk) {
    const part = all.slice(i, i + chunk);
    const buf = await git(repo, ["cat-file", "--batch"], `${part.join("\n")}\n`);
    let pos = 0;
    while (pos < buf.length) {
      const nl = buf.indexOf(0x0a, pos);
      if (nl < 0) break;
      const header = buf.toString("utf8", pos, nl).split(" ");
      pos = nl + 1;
      if (header[1] === "missing") continue;
      const size = Number(header[2]);
      out.set(header[0] as string, buf.subarray(pos, pos + size));
      pos += size + 1;
    }
  }
  return out;
}

/** UTF-8 text without a byte-order mark. */
export function text(blob: Buffer): string {
  return blob.toString("utf8").replace(/^﻿/, "");
}
