# The public console: the built site and the server in one process (docs/deploy.md).
# Secrets come from the host's environment. .dockerignore lists what may enter the image.
FROM node:22.24.0-slim AS base
WORKDIR /srv
COPY package.json package-lock.json ./
COPY app/package.json app/
COPY web/package.json web/

FROM base AS web
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY web web
ARG PUBLIC_SITE_ORIGIN
RUN PUBLIC_SITE_ORIGIN="$PUBLIC_SITE_ORIGIN" npm run build:web

FROM base
ENV NODE_ENV=production
RUN npm ci --omit=dev -w app --no-audit --no-fund && npm cache clean --force
COPY app/src app/src
COPY deployments deployments
COPY --from=web /srv/web/dist web/dist
# Node runs the TypeScript sources directly by stripping their types.
CMD ["node", "--disable-warning=ExperimentalWarning", "app/src/server.ts"]
