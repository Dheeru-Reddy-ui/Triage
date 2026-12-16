# syntax=docker/dockerfile:1.7
# Ingestion jobs (daily Cloudification sync, catalog builds). Build from the repo root:
#   docker build -f packages/ingest/Dockerfile .
FROM node:22-alpine
RUN apk add --no-cache git && corepack enable && corepack prepare pnpm@10.34.5 --activate
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter "@triage/ingest..." && chown -R node:node /repo
USER node
# data/ (clones and catalog) is a volume: the job keeps its clones between runs.
VOLUME ["/repo/data/repos", "/repo/data/catalog"]
ENTRYPOINT ["pnpm", "--filter", "@triage/ingest", "run", "ingest"]
CMD ["sync-cr"]
