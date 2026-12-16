/**
 * abapGit file naming: `<name>.<type>[.<part>].<ext>` below the starting folder, lower case, with `#`
 * for the slashes of a namespace (`#abapgit#cl_x.clas.abap` is `/ABAPGIT/CL_X`). A folder is a
 * package; with folder logic PREFIX a subfolder's package is its parent's name, `_` and the folder.
 */

export interface AbapGitFile {
  /** Repository path. */
  path: string;
  /** Upper-case object type, such as CLAS. */
  type: string;
  /** Upper-case object name; namespaces keep their slashes. */
  name: string;
  /** What follows the type: `abap`, `xml`, `locals_imp.abap`, a function module's `z_fm.abap`. */
  part: string;
  /** Folder below the starting folder, `/`-separated, empty at the top. */
  folder: string;
  /** File name without the folder. */
  file: string;
}

export interface RepoLayout {
  /** Starting folder with a trailing slash and no leading one, such as `src/`. */
  startingFolder: string;
  folderLogic: "PREFIX" | "FULL";
  /** Package of the starting folder. */
  rootPackage: string;
}

const FILE = /^([^.]+)\.([a-z0-9]{4})\.(.+)$/;

export function objectNameOf(stem: string): string {
  return stem.replace(/#/g, "/").toUpperCase();
}

/** Package of a folder below the starting folder. */
export function packageOf(folder: string, layout: RepoLayout): string {
  if (folder === "") return layout.rootPackage;
  const parts = folder.split("/").filter((p) => p !== "");
  if (layout.folderLogic === "FULL") return objectNameOf(parts[parts.length - 1] as string);
  return [layout.rootPackage, ...parts.map((p) => p.toUpperCase())].join("_");
}

export function parseAbapGitPath(path: string, layout: RepoLayout): AbapGitFile | undefined {
  if (!path.startsWith(layout.startingFolder)) return undefined;
  const rel = path.slice(layout.startingFolder.length);
  const slash = rel.lastIndexOf("/");
  const folder = slash >= 0 ? rel.slice(0, slash) : "";
  const file = slash >= 0 ? rel.slice(slash + 1) : rel;
  const m = FILE.exec(file);
  if (!m) return undefined;
  const type = (m[2] as string).toUpperCase();
  // A folder's package.devc.xml describes the folder's package, whatever the file is called.
  const name = type === "DEVC" ? packageOf(folder, layout) : objectNameOf(m[1] as string);
  return { path, type, name, part: m[3] as string, folder, file };
}

/** Reads `.abapgit.xml`; defaults are abapGit's own. */
export function readLayout(dotAbapGit: string | undefined, rootPackage: string): RepoLayout {
  const start = /<STARTING_FOLDER>([^<]*)<\/STARTING_FOLDER>/.exec(dotAbapGit ?? "")?.[1] ?? "/src/";
  const logic = /<FOLDER_LOGIC>([^<]*)<\/FOLDER_LOGIC>/.exec(dotAbapGit ?? "")?.[1] ?? "PREFIX";
  const trimmed = start.replace(/^\/+/, "");
  return {
    startingFolder: trimmed === "" || trimmed.endsWith("/") ? trimmed : `${trimmed}/`,
    folderLogic: logic === "FULL" ? "FULL" : "PREFIX",
    rootPackage,
  };
}
