import { sarif, Triage } from "./sdk.mjs";

const env = process.env;
const sdk = new Triage(env.TRIAGE_API_URL, env.TRIAGE_TOKEN);
const result = await sdk.review(
  env.TRANSPORT,
  env.TARGET,
  "action-" + env.GITHUB_RUN_ID + "-" + env.GITHUB_RUN_ATTEMPT + "-" + env.TRANSPORT + "-" + env.TARGET,
);
console.log(JSON.stringify(sarif(result)));
if (result.decision === "BLOCK") process.exitCode = 2;
