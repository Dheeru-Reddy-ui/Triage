import type { ADTClient } from "abap-adt-api";
import { key, type Report, type Scope, transport } from "./protocol.js";

export type Reader = Pick<
  ADTClient,
  | "transportDetails"
  | "objectStructure"
  | "getObjectSource"
  | "searchObject"
  | "atcCheckVariant"
  | "createAtcRun"
  | "atcWorklists"
  | "unitTestRun"
>;
const paths = { PROG: "programs/programs", CLAS: "oo/classes", INTF: "oo/interfaces" };
function urlFor(object: string) {
  const [type, name] = key.parse(object).split(":");
  return "/sap/bc/adt/" + paths[type as keyof typeof paths] + "/" + name?.toLowerCase();
}

async function validateObject(client: Pick<Reader, "searchObject">, object: string, pkg: string) {
  const url = urlFor(object);
  const results = await client.searchObject(object.slice(5), undefined, 100);
  if (
    !results.some(
      (r) =>
        r["adtcore:uri"].toLowerCase() === url &&
        r["adtcore:name"] === object.slice(5) &&
        r["adtcore:packageName"] === pkg,
    )
  )
    throw Error("Object outside approved package");
  return url;
}

const released = (status: string) => ["R", "RELEASED"].includes(status.toUpperCase());
export async function readChange(client: Reader, scope: Scope, id: string) {
  if (!scope.transports.includes(transport.parse(id))) throw Error("Transport outside watch list");
  const observedAt = new Date().toISOString();
  const request = await client.transportDetails(id);
  if (request["tm:number"] !== id) throw Error("Unexpected transport");
  if (!["D", "L", "R", "MODIFIABLE", "RELEASED"].includes(request["tm:status"].toUpperCase()))
    throw Error("Unknown transport status");
  const objects = new Set<string>();
  for (const task of [request, ...request.tasks])
    for (const entry of task.objects) {
      if (entry["tm:pgmid"] !== "R3TR") throw Error("Unsupported subobject");
      objects.add(key.parse(entry["tm:type"] + ":" + entry["tm:name"]));
    }
  if (!objects.size || objects.size > 50) throw Error("Unsupported transport size");
  const sources: Record<string, string> = {};
  const timestamps: number[] = [];
  for (const object of [...objects].sort()) {
    const url = await validateObject(client, object, scope.package);
    const metadata = (await client.objectStructure(url, "active")).metaData;
    if (metadata["adtcore:name"] !== object.slice(5)) throw Error("Unexpected active object");
    timestamps.push(metadata["adtcore:changedAt"]);
    sources[object] = await client.getObjectSource(url + "/source/main", { version: "active" });
  }
  return {
    type: "review" as const,
    observedAt,
    changedAt: timestamps.every((t) => Number.isFinite(t) && t > 0)
      ? new Date(Math.max(...timestamps)).toISOString()
      : null,
    system: scope.system,
    package: scope.package,
    transport: id,
    owner: request["tm:owner"],
    released: released(request["tm:status"]),
    sources,
    tasks: request.tasks.map((t) => ({
      id: t["tm:number"],
      owner: t["tm:owner"],
      released: released(t["tm:status"]),
    })),
  };
}

export async function runChecks(client: Reader, sources: Report["sources"], variant: string) {
  if (!/^[A-Z0-9_]{1,40}$/.test(variant)) throw Error("Invalid ATC variant");
  const checks = { atc: 0, critical: 0, tests: 0, alerts: 0 };
  for (const object of Object.keys(sources)) {
    const url = urlFor(object);
    const list = await client.atcCheckVariant(variant);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(list)) throw Error("Invalid ATC worklist");
    const run = await client.createAtcRun(list, url);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(run.id) || run.infos.some((info) => info.type === "E"))
      throw Error("ATC failed");
    const work = await client.atcWorklists(run.id);
    if (!work.objectSetIsComplete || work.id !== run.id) throw Error("ATC worklist incomplete");
    for (const entry of work.objects)
      for (const f of entry.findings) {
        checks.atc++;
        if (f.priority <= 2) checks.critical++;
      }
    for (const c of await client.unitTestRun(url, {
      harmless: true,
      dangerous: false,
      critical: false,
      short: true,
      medium: false,
      long: false,
    })) {
      checks.tests += c.testmethods.length;
      checks.alerts += c.alerts.length + c.testmethods.reduce((n, m) => n + m.alerts.length, 0);
    }
  }
  return checks;
}

// The outbound socket has no path to either mutation. Each invocation requires a fresh exact confirmation.
export async function mutate(
  client: Reader & Pick<ADTClient, "createTransport" | "transportRelease">,
  scope: Scope,
  args: string[],
  confirm: (phrase: string) => Promise<string>,
) {
  const [action, value, ...rest] = args;
  if (!value) throw Error("Missing action target");
  let execute: () => Promise<string>;
  if (action === "create") {
    const url = await validateObject(client, value, scope.package);
    const title = rest.join(" ");
    if (!/^[a-zA-Z0-9 ._()-]{5,60}$/.test(title)) throw Error("Invalid transport description");
    execute = async () =>
      transport.parse(await client.createTransport(url + "/source/main", title, scope.package));
  } else if (action === "release" && !rest.length) {
    const before = await readChange(client, scope, value);
    if (before.released || before.tasks.some((t) => !t.released)) throw Error("Transport not eligible");
    execute = async () => {
      const after = await readChange(client, scope, value);
      if (JSON.stringify({ ...before, observedAt: null }) !== JSON.stringify({ ...after, observedAt: null }))
        throw Error("Transport changed");
      const result = await client.transportRelease(value, false, false);
      if (!result.length || result.some((r) => r["chkrun:status"] !== "released"))
        throw Error("Release not confirmed");
      return value;
    };
  } else throw Error("Unknown action");
  const phrase = [action, scope.system, scope.package, value, ...rest].join(" ");
  if ((await confirm(phrase)) !== phrase) throw Error("Consent declined");
  return execute();
}
