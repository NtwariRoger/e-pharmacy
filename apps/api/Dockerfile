# Build from the repository root:  docker build -f apps/api/Dockerfile -t ropharma-api .
# Debian slim (not Alpine) so argon2's prebuilt native binary works without a compiler.

FROM node:20-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN npm ci --workspace @ropharma/api --workspace @ropharma/shared --include-workspace-root --no-audit --no-fund

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build:api

FROM node:20-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN npm ci --omit=dev --workspace @ropharma/api --workspace @ropharma/shared --include-workspace-root --no-audit --no-fund \
  && npm cache clean --force
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
# Writable directory for STORAGE_DRIVER=local (mount a volume here); unused with S3.
RUN mkdir -p /app/storage && chown node:node /app/storage

USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://localhost:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Run `node apps/api/dist/scripts/sync-indexes.js` as a release step before starting new versions.
CMD ["node", "apps/api/dist/main.js"]
