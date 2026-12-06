# syntax=docker/dockerfile:1

# ==============================================================================
# Stage 1: Build Frontend & Pre-seed Built-in Sample PBF Directories
# ==============================================================================
FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY index.html tsconfig.json vite.config.ts metadata.json ./
COPY src ./src
COPY server ./server
COPY server.ts ./
COPY data ./data

RUN mkdir -p /app/data/pbf /app/data/index /app/data/tmp \
  && ./node_modules/.bin/tsx -e "import { ensureBuiltInJakartaPbf } from './server/pbf/sampleBuilder.ts'; import { ensureBuiltInInterIslandPbf } from './server/pbf/interIslandSampleBuilder.ts'; (async () => { await ensureBuiltInJakartaPbf('/app/data/pbf/jakarta-pusat.osm.pbf'); await ensureBuiltInInterIslandPbf('/app/data/pbf/nusantara-lintas-pulau.osm.pbf'); })();" \
  && npm run build

# ==============================================================================
# Stage 2: Production Runner (Express + ORS v2 API + PostGIS/pgRouting Client)
# ==============================================================================
FROM node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOME=/home/node
ENV NODE_OPTIONS="--max-old-space-size=2048"
ENV UV_THREADPOOL_SIZE=8

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund \
  && npm install --no-save --no-audit --no-fund tsx \
  && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/tsconfig.json ./tsconfig.json
COPY --from=builder /app/metadata.json ./metadata.json
COPY --from=builder /app/data/pbf ./data/pbf
COPY --from=builder /app/data/index ./data/index
COPY --from=builder /app/data/tmp ./data/tmp
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
  && chmod +x /usr/local/bin/docker-entrypoint.sh \
  && mkdir -p /app/data/pbf /app/data/index /app/data/tmp \
  && chown -R node:node /app \
  && chmod -R u+rwX,g+rwX /app/data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/v2/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["./node_modules/.bin/tsx", "server.ts"]
