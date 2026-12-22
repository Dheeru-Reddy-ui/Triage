import { execFileSync } from "node:child_process";

/** Paths that can't change a run's numbers: notes, docs and published reports. Files git ignores never count. */
const IRRELEVANT = [":!docs", ":!evals/published", ":!evals/notes"];

/** The code a run measured. */
export interface Revision {
  commit: string;
  /** The tree differed from the commit, so the numbers belong to no commit. */
  dirty: boolean;
}

export function revision(root: string): Revision {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  try {
    // A checkout nested in another working tree must never inherit the parent's revision.
    if (git("rev-parse", "--show-prefix")) return { commit: "unknown", dirty: true };
    const commit = git("rev-parse", "--short", "HEAD");
    const changes = git("status", "--porcelain", "--", ".", ...IRRELEVANT);
    return { commit, dirty: changes.length > 0 };
  } catch {
    return { commit: "unknown", dirty: true };
  }
}

/** "66b4c8f", or "66b4c8f + uncommitted changes". */
export const describeRevision = (r: Revision): string =>
  r.dirty ? `${r.commit} + uncommitted changes` : r.commit;
