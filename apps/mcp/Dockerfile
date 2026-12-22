FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@10.34.5 --activate
COPY . .
RUN pnpm install --frozen-lockfile --filter "@triage/mcp..." \
 && pnpm --filter @triage/sdk build \
 && pnpm --filter @triage/mcp build \
 && pnpm --filter @triage/mcp --prod deploy --legacy /out

FROM node:22-alpine
ENV NODE_ENV=production HOST=0.0.0.0 MCP_PORT=8041
WORKDIR /app
COPY --from=build /out/ ./
USER node
EXPOSE 8041
CMD ["node","dist/index.js"]
