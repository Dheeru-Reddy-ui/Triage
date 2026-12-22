import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import openapiTS, { astToString } from "openapi-typescript";

const path = process.env.CALM_SPEC ?? "contracts/cloud-alm.local.json";
const source = astToString(await openapiTS(pathToFileURL(resolve(path))));
if (!source.includes('"/tasks"') || !source.includes('"/tasks/{id}"'))
  throw new Error("Check SAP Task API paths before replacing bindings");
await writeFile("src/generated/cloud-alm.d.ts", source);
console.log("Generated Cloud ALM bindings from", path);
