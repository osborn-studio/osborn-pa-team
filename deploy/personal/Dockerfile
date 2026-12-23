FROM public.ecr.aws/docker/library/node:22.23.2-bookworm AS source
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --chmod=0755 src/ ./
COPY patches/ /patches/
RUN git apply --no-index /patches/*.patch

FROM source AS build
RUN npm ci --ignore-scripts --no-audit --no-fund
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_BASE_URL
ARG NEXT_PUBLIC_INBOX_TOKEN=""
ARG NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED
ARG NEXT_PUBLIC_APP_STATE_DURABLE
ARG NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS
ARG NEXT_PUBLIC_BRAIN_MACHINE_ENABLED
ARG NEXT_PUBLIC_PA_BRIDGE_ENABLED
ARG NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED
RUN npm run build --workspace human-calendar && rm -rf apps/web/.next/cache

FROM source AS app
ENV NODE_ENV=production
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build --chown=node:node /app/apps/web/.next apps/web/.next
WORKDIR /app/apps/web
USER node
CMD ["node", "personal.mjs"]
