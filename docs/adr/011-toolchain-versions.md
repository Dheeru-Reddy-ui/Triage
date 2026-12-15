# ADR-011: Toolchain versions differ from the plan

- Status: accepted
- Date: 2026-12-15

## Context

The plan names Node.js 26 LTS, pnpm 12, Python 3.13 and "one pinned TypeScript version (not 7.0)".
The build machine has Node.js 22.15, pnpm 10.34.5 and Python 3.12.5.

## Decision

| Tool       | Plan                        | Used                       | Why                                                                                                                                  |
| ---------- | --------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Node.js    | 26 LTS                      | 22.15 (`engines: >=22.12`) | Installed on the build machine. Every chosen library supports it; Hono 5 needs 22.12 or later. Containers and CI use the same major. |
| pnpm       | 12                          | 10.34.5                    | Already installed globally; upgrading would change a tool other projects on the machine use.                                         |
| TypeScript | one pinned version, not 7.0 | 6.0.3                      | 7.0 is the native compiler the plan's gotcha list excludes.                                                                          |
| Python     | 3.13                        | 3.12.5                     | Installed; FastAPI, LightGBM, scikit-learn, MAPIE, SHAP, polars, PyDriller and MLflow all support 3.12.                              |

## Consequences

Revisit at P18 hardening. Moving to Node 26 and pnpm 12 is a version bump plus a CI run.
