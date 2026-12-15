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
  reactStrictMode: true,
};

export default config;
