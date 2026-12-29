FROM oven/bun:1.5.0 AS builder

WORKDIR /app

COPY package.json bunfig.toml* bun.lock* tsconfig.base.json ./
COPY packages ./packages
COPY apps/server ./apps/server

RUN bun install --frozen-lockfile \
    && bun run --filter '@okf-kb/*' --if-present build

FROM oven/bun:1.5.0 AS runner

RUN apt-get update \
    && apt-get install -y --no-install-recommends git curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder --chown=bun:bun /app /app

RUN mkdir -p /data && chown -R bun:bun /data

ENV NODE_ENV=production \
    PORT=3100 \
    DATA_DIR=/data \
    SERVER_ROLE=all

USER bun

EXPOSE 3100

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=5 \
    CMD ["curl", "-fsS", "http://localhost:3100/health/ready"]

CMD ["bun", "--cwd", "/app/apps/server", "run", "start"]
