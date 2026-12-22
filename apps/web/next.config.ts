import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const config: NextConfig = {
  output: "standalone",
  // Monorepo: trace files from the workspace root so the standalone build includes workspace packages.
  outputFileTracingRoot: root,
  turbopack: { root },
  transpilePackages: ["@triage/ui"],
  poweredByHeader: false,
  // The sidebar keeps its theme and shortcut buttons in the bottom-left corner.
  devIndicators: { position: "bottom-right" },
  reactStrictMode: true,
  // The browser talks to one origin: sign-in (Better Auth in the API) and the /v1 API go through this
  // app, so the session cookie is first-party and no CORS is needed.
  async rewrites() {
    const api = process.env.TRIAGE_API_URL ?? "http://localhost:8040";
    return [
      { source: "/openapi.json", destination: api + "/openapi.json" },
      { source: "/api/auth/:path*", destination: `${api}/api/auth/:path*` },
      { source: "/v1/:path*", destination: `${api}/v1/:path*` },
    ];
  },
};

export default config;
