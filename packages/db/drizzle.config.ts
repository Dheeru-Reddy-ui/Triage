import { defineConfig } from "drizzle-kit";

// partitioned.ts is left out on purpose: migration 0001 creates those tables by hand.
export default defineConfig({
  dialect: "postgresql",
  schema: [
    "./src/schema/bridge.ts",
    "./src/schema/queue.ts",
    "./src/schema/analytics.ts",
    "./src/schema/auth.ts",
    "./src/schema/tenancy.ts",
    "./src/schema/reviews.ts",
    "./src/schema/releases.ts",
    "./src/schema/vault.ts",
    "./src/schema/integration.ts",
    "./src/schema/retrofit.ts",
    "./src/schema/tests.ts",
    "./src/schema/incidents.ts",
    "./src/schema/developer.ts",
  ],
  out: "./drizzle",
  strict: true,
  verbose: false,
});
