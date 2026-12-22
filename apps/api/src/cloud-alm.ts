import type { paths } from "./generated/cloud-alm";

type Create = paths["/tasks"]["post"]["requestBody"]["content"]["application/json"];
type Update = paths["/tasks/{id}"]["patch"]["requestBody"]["content"]["application/json"];
type List = paths["/tasks"]["get"]["responses"][200]["content"]["application/json"];
type Config =
  | { mode: "sandbox"; url: string; apiKey: string }
  | { mode: "prism"; url: string }
  | { mode: "tenant"; url: string; tokenUrl: string; clientId: string; clientSecret: string };
export class CloudAlm {
  private base: URL;
  private token?: { bearer: string; until: number };
  constructor(
    private config: Config,
    private send: typeof fetch = fetch,
  ) {
    const url = new URL(config.url);
    if (url.username || url.password || url.search || url.hash) throw new Error("Invalid Cloud ALM URL");
    switch (config.mode) {
      case "prism":
        if (url.hostname !== "127.0.0.1" || url.protocol !== "http:")
          throw new Error("Prism must use loopback");
        break;
      case "sandbox":
        if (url.origin !== "https://sandbox.api.sap.com" || !config.apiKey)
          throw new Error("Invalid sandbox");
        break;
      case "tenant": {
        const auth = new URL(config.tokenUrl);
        if (
          !url.hostname.endsWith(".alm.cloud.sap") ||
          url.protocol !== "https:" ||
          auth.protocol !== "https:" ||
          auth.username ||
          auth.password ||
          !config.clientId ||
          !config.clientSecret
        )
          throw new Error("Invalid tenant credentials");
      }
    }
    this.base = new URL(url.href.replace(/\/?$/, "/"));
  }
  private async headers(): Promise<Record<string, string>> {
    const cfg = this.config;
    if (cfg.mode === "prism") return {};
    if (cfg.mode === "sandbox") return { APIKey: cfg.apiKey };
    if (!this.token || this.token.until <= Date.now()) {
      const response = await this.send(cfg.tokenUrl, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          authorization: "Basic " + Buffer.from(cfg.clientId + ":" + cfg.clientSecret).toString("base64"),
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      });
      if (!response.ok) throw new Error("Cloud ALM authorization failed");
      const auth = (await response.json()) as { access_token: string; expires_in: number };
      if (typeof auth.access_token !== "string" || !auth.access_token)
        throw new Error("Cloud ALM token missing");
      this.token = {
        bearer: auth.access_token,
        until: Date.now() + Math.max(0, Number(auth.expires_in) - 60) * 1000,
      };
    }
    return { authorization: "Bearer " + this.token.bearer };
  }
  private async request(method: string, path: string, data?: unknown) {
    if (method !== "GET" && this.config.mode !== "prism")
      throw new Error("Cloud ALM writes are limited to Prism");
    const response = await this.send(new URL(path, this.base), {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        ...(await this.headers()),
        accept: "application/json",
        ...(data ? { "content-type": "application/json" } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    if (!response.ok) throw new Error("Cloud ALM returned " + response.status);
    return response.status === 204 ? undefined : response.json();
  }
  async tasks(projectId: string): Promise<List> {
    const data = await this.request("GET", "tasks?projectId=" + encodeURIComponent(projectId));
    if (!Array.isArray(data)) throw new Error("Invalid Cloud ALM task list");
    return data;
  }
  create(task: Create) {
    return this.request("POST", "tasks", task);
  }
  update(id: string, body: Update) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error("Invalid task ID");
    return this.request("PATCH", "tasks/" + id, body);
  }
}
