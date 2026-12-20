FROM node:22-bookworm-slim AS build
WORKDIR /opt/merowl
RUN npm install -g pnpm@10.28.2
COPY LICENSE package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
RUN pnpm install --frozen-lockfile --ignore-scripts
ARG VITE_MEROWL_SOURCE_URL
RUN pnpm build

FROM node:22-bookworm-slim AS service
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/merowl
COPY --from=build /opt/merowl ./
USER node

FROM nginx:alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /opt/merowl/apps/web/dist /usr/share/nginx/html
