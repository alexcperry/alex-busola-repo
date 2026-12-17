# syntax=docker/dockerfile:1
# Busola app image. Built and started by docker-compose.yml; see deploy/README.md.
ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# simli-client 3.0.2 only builds on case-insensitive file systems; see the script.
RUN node scripts/fix-case-sensitive-imports.mjs
# Browser-visible feature flags are fixed when the image is built.
ARG NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW=1
ARG NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE=0
ARG NEXT_PUBLIC_BUSOLA_SPECULATIVE_ADVISER=0
ENV NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW=${NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW} \
    NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE=${NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE} \
    NEXT_PUBLIC_BUSOLA_SPECULATIVE_ADVISER=${NEXT_PUBLIC_BUSOLA_SPECULATIVE_ADVISER}
RUN node node_modules/next/dist/bin/next build && npm prune --omit=dev

FROM node:${NODE_VERSION}-bookworm-slim
WORKDIR /app
# DEMO_ENV and SANDBOX_PORT keep the app's existing request guards satisfied: the
# Caddy proxy presents every request as coming from 127.0.0.1:3221.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    DEMO_ENV=sandbox \
    SANDBOX_PORT=3221 \
    BUSOLA_STATE_DB_PATH=/data/living-trip.sqlite
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3221
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3221/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "scripts/start-container.mjs"]
