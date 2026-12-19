import { defineConfig } from "vitest/config";

// Integration tests: each file starts its own PGlite database, migrates it, and drives releases
// through the gate's review and the import simulator on real transports. Alone, a test takes a
// second or two; while every package tests at once, some ran past vitest's defaults (5 seconds a
// test, 10 a hook) and failed the tests after them. These limits still catch a hang.
export default defineConfig({ test: { testTimeout: 30_000, hookTimeout: 60_000 } });
