import { type AbapGitFile, objectNameOf, packageOf, parseAbapGitPath, type RepoLayout } from "./naming";

/**
 * Which object a repository file belongs to. Mostly the object its name gives; two exceptions:
 *  - a function group's function modules are objects of their own (FUNC, as in the TRiage model), so
 *    `zgrp.fugr.z_fm.abap` belongs to FUNC:Z_FM while the group's XML and includes stay with FUGR;
 *  - every folder's `package.devc.xml` describes that folder's package, so it is renamed after it.
 */
export interface FileOwner {
  /** Object key, TYPE:NAME. */
  key: string;
  type: string;
  name: string;
  /** Package of the folder the file is in. */
  package: string;
  /** File name inside the object version: the abapGit name, unique across the repository. */
  fileName: string;
  /** For FUNC: the function group. */
  group?: string | undefined;
}

/** Includes of a function group are `l<group>…` and `sapl<group>`, namespace prefix in front. */
function isGroupInclude(groupStem: string, part: string): boolean {
  const m = /^(#[^#]+#)?(.+)$/.exec(groupStem);
  const prefix = m?.[1] ?? "";
  const base = m?.[2] ?? groupStem;
  const stem = part.replace(/\.(abap|xml)$/, "");
  return stem.startsWith(`${prefix}l${base}`) || stem === `${prefix}sapl${base}`;
}

export function ownerOf(file: AbapGitFile, layout: RepoLayout): FileOwner {
  const pkg = packageOf(file.folder, layout);
  if (file.type === "DEVC") {
    return {
      key: `DEVC:${pkg}`,
      type: "DEVC",
      name: pkg,
      package: pkg,
      fileName: `${pkg.toLowerCase().replace(/\//g, "#")}.devc.xml`,
    };
  }
  if (file.type === "FUGR" && file.part !== "xml") {
    const groupStem = file.file.slice(0, file.file.indexOf("."));
    if (file.part.endsWith(".abap") && !isGroupInclude(groupStem, file.part)) {
      const fm = objectNameOf(file.part.slice(0, -".abap".length));
      return {
        key: `FUNC:${fm}`,
        type: "FUNC",
        name: fm,
        package: pkg,
        fileName: file.file,
        group: file.name,
      };
    }
  }
  return {
    key: `${file.type}:${file.name}`,
    type: file.type,
    name: file.name,
    package: pkg,
    fileName: file.file,
  };
}

export function ownerOfPath(path: string, layout: RepoLayout): FileOwner | undefined {
  const file = parseAbapGitPath(path, layout);
  return file ? ownerOf(file, layout) : undefined;
}
