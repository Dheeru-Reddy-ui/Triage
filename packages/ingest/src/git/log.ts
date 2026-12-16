import { gitText } from "./git";

/** One file change of a commit against its first parent. */
export interface RawChange {
  status: "A" | "M" | "D" | "T";
  path: string;
  /** New blob id; all zeros for a deletion. */
  blob: string;
}

export interface CommitInfo {
  sha: string;
  parents: string[];
  author: string;
  authorDate: string;
  commitDate: string;
  message: string;
  changes: RawChange[];
}

const FORMAT = "%x1e%H%x1f%P%x1f%an%x1f%aI%x1f%cI%x1f%B%x1d";

/** Parses `git log --raw` output written with {@link FORMAT}. */
export function parseLog(out: string): CommitInfo[] {
  const commits: CommitInfo[] = [];
  for (const chunk of out.split("\x1e")) {
    if (chunk.trim() === "") continue;
    const end = chunk.indexOf("\x1d");
    const [sha, parents, author, authorDate, commitDate, message] = chunk.slice(0, end).split("\x1f");
    const changes: RawChange[] = [];
    for (const line of chunk.slice(end + 1).split("\n")) {
      // :100644 100644 <old> <new> M<TAB>path
      const m = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) ([AMDT])\d*\t(.+)$/.exec(line);
      if (m)
        changes.push({ status: m[2] as RawChange["status"], path: m[3] as string, blob: m[1] as string });
    }
    commits.push({
      sha: sha as string,
      parents: (parents ?? "").split(" ").filter((p) => p !== ""),
      author: author ?? "",
      authorDate: authorDate ?? "",
      commitDate: commitDate ?? "",
      message: (message ?? "").trim(),
      changes,
    });
  }
  return commits;
}

/**
 * The first-parent history of `ref` that touches `folder`, oldest first. A merge shows as one commit
 * with its changes against the first parent, so a merged pull request is one change.
 */
export async function mainlineCommits(repo: string, ref: string, folder: string): Promise<CommitInfo[]> {
  const out = await gitText(repo, [
    "log",
    "--first-parent",
    "--diff-merges=first-parent",
    "--reverse",
    // The first commit's files show as added.
    "--root",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    `--format=${FORMAT}`,
    ref,
    "--",
    folder === "" ? "." : folder,
  ]);
  return parseLog(out);
}

/** Commits on the first-parent line of `ref`, newest first. */
export async function mainline(repo: string, ref: string): Promise<string[]> {
  return (await gitText(repo, ["rev-list", "--first-parent", ref])).split("\n").filter((s) => s !== "");
}

/**
 * Tags with the commits they point at and those commits' dates (UTC), newest first. An annotated
 * tag is peeled to its commit.
 */
export async function tagsByDate(
  repo: string,
): Promise<Array<{ tag: string; commit: string; date: string }>> {
  const out = await gitText(repo, [
    "for-each-ref",
    "--format=%(refname:short)%1f%(*objectname)%1f%(objectname)%1f%(*committerdate:iso-strict)%1f%(committerdate:iso-strict)",
    "refs/tags",
  ]);
  const tags: Array<{ tag: string; commit: string; date: string }> = [];
  for (const line of out.split("\n")) {
    if (line === "") continue;
    const [tag, peeled, object, peeledDate, date] = line.split("\x1f");
    const commit = peeled || object;
    const when = peeledDate || date;
    if (!tag || !commit || !when) continue;
    tags.push({ tag, commit, date: new Date(when).toISOString() });
  }
  return tags.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.tag < b.tag ? -1 : 1));
}
