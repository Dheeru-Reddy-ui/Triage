import { defineConfig } from "vitest/config";

/**
 * The tests StrykerJS runs against mutated checks (stryker.config.json): core's unit tests and the
 * golden set G (packages/evals/test/golden.test.ts), which imports this package through the
 * workspace link. That link is why Stryker mutates in place instead of in a copied sandbox. The
 * property tests are left out: they test the planner, at 10,000 runs.
 */
export default defineConfig({
  test: {
    dir: "..",
    include: ["core/test/**/*.test.ts", "evals/test/golden.test.ts"],
    exclude: ["**/node_modules/**", "core/test/planner.props.test.ts"],
    // One module graph for all files: abaplint loads once per run instead of once per file. The tests
    // share no mutable state; the parse caches in src/abap are keyed by content.
    isolate: false,
  },
});
