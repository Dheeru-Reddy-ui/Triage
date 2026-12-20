import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** What Windows answers a rename with while another process (a virus scan, the indexer) holds a file. */
const TRANSIENT = new Set(["EPERM", "EACCES", "EBUSY"]);

/** The writers here are synchronous, so their waits are too. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Renames `from` over `to`, retrying for about two seconds while the error is one that Windows gives
 * when another process briefly holds either file. Elsewhere such a rename never fails this way.
 */
export function renameRetrying(
  from: string,
  to: string,
  rename: (from: string, to: string) => void = renameSync,
  sleep: (ms: number) => void = sleepSync,
): void {
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === undefined || !TRANSIENT.has(code) || waited >= 2_000) throw e;
      const ms = Math.min(20 * 2 ** attempt, 250);
      sleep(ms);
      waited += ms;
    }
  }
}

/** Writes `text` to `path` through a temporary file, so a reader never sees half of it. */
export function writeFileAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameRetrying(tmp, path);
}
