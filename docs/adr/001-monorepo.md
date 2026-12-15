# ADR-001: One monorepo with pnpm workspaces and Turborepo

- Status: accepted
- Date: 2026-12-15

## Context

TRiage has eight apps (web, api, worker, mcp, cli, bridge, ml, docs) and nine packages. The engine in
`packages/core` runs inside the API, the Temporal worker, the CLI, the MCP server and the web app. Its
zod schemas are API contracts and LLM output schemas at the same time. A change to one check often
touches the engine, the API, the UI and the eval set together.

## Decision

- One repository. pnpm workspaces (strict, no phantom dependencies) and Turborepo for the task graph
  and its cache. Biome for lint and format.
- Internal packages export TypeScript source (`"exports": "./src/index.ts"`) with
  `moduleResolution: bundler`. Nothing is built between packages. Apps bundle at the edge: esbuild for
  api, worker, cli and mcp; Next.js for web.
- `packages/core` stays pure: a Biome `noRestrictedImports` override forbids `node:fs`, `node:net`,
  `node:http`, `node:child_process`, `pg`, `undici`, `@triage/db` and `@triage/ai` there.
- A `preinstall` guard refuses npm and yarn.

## Consequences

- One lockfile and atomic changes across engine, API, UI and evals.
- Internal packages can't be published as they are. The SDK and CLI get real builds when they ship
  (P15).

## Alternatives considered

- Nx: more machinery than this repo needs.
- Separate repositories: version skew between engine, API and evals; changes stop being atomic.
- npm workspaces: hoisting hides missing dependencies.
