FROM public.ecr.aws/docker/library/node:22@sha256:43ec2f95b8038531965a53e6f0ac513eaf732ca2e94684e3f68f8720884201a7 AS base
WORKDIR /app
# BuildKit also applies this mode to new parent directories, which node must traverse.
COPY --chmod=0755 package.json package-lock.json ./
COPY --chmod=0755 packages/contract/package.json packages/contract/
COPY --chmod=0755 packages/rules/package.json packages/rules/
COPY --chmod=0755 apps/cli/package.json apps/cli/
COPY --chmod=0755 apps/server/package.json apps/server/
COPY --chmod=0755 apps/web/package.json apps/web/

FROM base AS build
RUN npm ci --ignore-scripts
COPY tsconfig.base.json ./
COPY packages/ packages/
COPY apps/ apps/
ARG VITE_OSPA_CLI_ORIGIN
RUN npm run build

FROM base AS runtime
ENV NODE_ENV=production
RUN npm ci --ignore-scripts --omit=dev && npm cache clean --force
COPY --chmod=0755 --from=build /app/apps/server/dist apps/server/dist
COPY --chmod=0755 --from=build /app/apps/web/dist apps/web/dist
COPY --chmod=0755 --from=build /app/apps/cli/dist/ospa.mjs* apps/web/dist/cli/
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "apps/server/dist/main.js"]
