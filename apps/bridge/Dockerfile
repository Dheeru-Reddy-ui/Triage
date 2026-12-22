FROM node:22-bookworm-slim AS build
WORKDIR /work
RUN corepack enable && corepack prepare pnpm@10.34.5 --activate
COPY patches/ ./patches/
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/bridge/package.json apps/bridge/
RUN pnpm install --filter @triage/bridge --frozen-lockfile --ignore-scripts
COPY apps/bridge/src apps/bridge/src
COPY apps/bridge/tsconfig*.json apps/bridge/
RUN pnpm --filter @triage/bridge build && pnpm --filter @triage/bridge deploy --legacy --ignore-scripts --prod /agent
FROM node:22-bookworm-slim
WORKDIR /agent
COPY --from=build /agent ./
COPY --from=build /work/apps/bridge/dist ./dist
USER node
ENTRYPOINT ["node","dist/main.js"]
