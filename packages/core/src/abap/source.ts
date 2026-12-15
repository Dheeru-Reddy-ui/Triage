import { objectName, objectType } from "../model/landscape";
import type { ObjectType, ObjectVersion } from "../model/types";

/** Object types whose versions carry ABAP source the gate analyses. */
export const CODE_TYPES: ReadonlySet<ObjectType> = new Set(["CLAS", "INTF", "PROG", "FUNC", "FUGR", "ENHO"]);
export const DDIC_TYPES: ReadonlySet<ObjectType> = new Set(["TABL", "DTEL", "DOMA", "TTYP"]);

export function isCodeKey(key: string): boolean {
  return CODE_TYPES.has(objectType(key));
}

/** Main ABAP source of a version: `source`, else the first .abap file of raw abapGit files. */
export function sourceOf(version: ObjectVersion | undefined): string | undefined {
  if (!version) return undefined;
  if (version.source !== undefined) return version.source;
  if (version.files) {
    const names = Object.keys(version.files).sort();
    const main =
      names.find((n) => n.endsWith(".clas.abap") || n.endsWith(".prog.abap")) ??
      names.find((n) => n.endsWith(".abap"));
    return main ? version.files[main] : undefined;
  }
  return undefined;
}

export function isCustomerName(name: string, ns: RegExp): boolean {
  return ns.test(name);
}

/** abapGit file name stem: lower case, namespace slashes become #. */
export function fileStem(key: string): string {
  return objectName(key).toLowerCase().replace(/\//g, "#");
}
