FROM oven/bun:1.5.0 AS builder

WORKDIR /app

COPY package.json bunfig.toml* bun.lock* tsconfig.base.json ./
COPY packages ./packages
COPY apps/web ./apps/web

RUN bun install --frozen-lockfile \
    && bun run --filter '@okf-kb/*' --if-present build

FROM nginx:1.30.9-alpine

COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080

CMD ["nginx", "-g", "daemon off;"]
