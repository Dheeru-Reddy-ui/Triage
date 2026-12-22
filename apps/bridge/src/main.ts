import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { ADTClient } from "abap-adt-api";
import { z } from "zod";
import { mutate } from "./adt.js";
import { endpoint, monitor } from "./agent.js";
import { scope, snapshot } from "./protocol.js";

const config = z.strictObject({
  scope,
  qa: snapshot,
  prod: snapshot,
  variant: z.string().regex(/^[A-Z0-9_]{1,40}$/),
  sap: z.url(),
  client: z.string().regex(/^\d{3}$/),
  user: z.string().min(1),
  api: z.url(),
});
const secret = async (path: string) => (await readFile(path, "utf8")).trim();
async function main() {
  const env = process.env;
  const s = config.parse(JSON.parse(await secret(env.BRIDGE_CONFIG ?? "/run/config.json")));
  const sap = new URL(s.sap);
  if (
    sap.protocol !== "https:" ||
    sap.origin !== s.sap.replace(/\/$/, "") ||
    env.NODE_TLS_REJECT_UNAUTHORIZED === "0"
  )
    throw Error("Require TLS");
  const auth = env.SAP_BEARER_FILE
    ? () => secret(env.SAP_BEARER_FILE as string)
    : await secret(env.SAP_PASSWORD_FILE ?? "/run/secrets/sap");
  const client = new ADTClient(sap.origin, s.user, auth, s.client, "EN", { timeout: 12000 });
  const args = process.argv.slice(2);
  try {
    if (args.length) {
      if (!process.stdin.isTTY || !process.stdout.isTTY || env.BRIDGE_ALLOW_WRITES !== "yes")
        throw Error("Writes disabled");
      const tty = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const result = await mutate(client, s.scope, args, (phrase) =>
          tty.question(
            "SAP " +
              sap.origin +
              " client " +
              s.client +
              " as " +
              s.user +
              "\nType exactly '" +
              phrase +
              "' to confirm: ",
          ),
        );
        console.log("SAP confirmed", args[0], result);
      } finally {
        tty.close();
      }
      return;
    }
    const abort = new AbortController();
    for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => abort.abort());
    await monitor(
      client,
      { ...s.scope, qa: s.qa, prod: s.prod, variant: s.variant },
      endpoint(s.api),
      await secret(env.BRIDGE_TOKEN_FILE ?? "/run/secrets/bridge"),
      abort.signal,
    );
  } finally {
    await client.logout().catch(() => {});
  }
}
main().catch(() => {
  console.error("Bridge stopped. Check configuration, credentials, SAP status and consent before retrying.");
  process.exitCode = 1;
});
