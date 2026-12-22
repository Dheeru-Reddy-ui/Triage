# syntax=docker/dockerfile:1.7
# Build from the repo root: docker build -f apps/api/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@10.34.5 --activate
COPY . .
RUN pnpm install --frozen-lockfile --filter "@triage/api..."
RUN pnpm --filter @triage/api build

FROM node:22-alpine
ENV NODE_ENV=production HOST=0.0.0.0 API_PORT=8040
WORKDIR /app
# The bundle, and the data files it reads beside itself (scripts/copy-assets.mjs).
COPY --from=build /repo/apps/api/dist/ ./
# Runtime readers locate their data relative to the workspace marker.
# Ship only the public fixtures and report, never the held-out evaluation set.
COPY --from=build /repo/pnpm-workspace.yaml ./
COPY --from=build /repo/infra/gateway/roles.yaml ./infra/gateway/
COPY --from=build /repo/packages/ai/prompts/ ./packages/ai/prompts/
COPY --from=build /repo/packages/db/drizzle/ ./packages/db/drizzle/
ENV TRIAGE_MIGRATIONS_DIR=/app/packages/db/drizzle
COPY --from=build /repo/evals/fixtures/ ./evals/fixtures/
COPY --from=build /repo/evals/catalog/ ./evals/catalog/
COPY --from=build /repo/evals/golden/ ./evals/golden/
COPY --from=build /repo/evals/published/latest.json ./evals/published/
USER node
EXPOSE 8040
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8040/healthz || exit 1
CMD ["node", "server.mjs"]
