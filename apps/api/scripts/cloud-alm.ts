import { CloudAlm } from "../src/cloud-alm";

const env = process.env;
function need(name: string) {
  const value = env[name];
  if (!value) throw new Error("Set " + name);
  return value;
}
const url = need("CALM_URL");
const client = new CloudAlm(
  env.CALM_MODE === "tenant"
    ? {
        mode: "tenant",
        url,
        tokenUrl: need("CALM_TOKEN_URL"),
        clientId: need("CALM_CLIENT_ID"),
        clientSecret: need("CALM_CLIENT_SECRET"),
      }
    : { mode: "sandbox", url, apiKey: need("CALM_API_KEY") },
);
const tasks = await client.tasks(need("CALM_PROJECT_ID"));
console.log("Cloud ALM returned %d tasks", tasks.length);
