# syntax=docker/dockerfile:1.7

# Keep build and runtime on the verified base; review this digest during runtime upgrades.
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS dependencies

RUN apk add --no-cache libc6-compat
WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts/vendor/next-eslint-glob/next-eslint-glob-2.0.0.tgz ./scripts/vendor/next-eslint-glob/
RUN npm ci

# Next.js standalone tracing follows the web entry point and therefore omits
# dependencies used only by operational scripts. Build the exact transitive
# production closure those scripts need without carrying the full build tree.
COPY scripts/build-runtime-ops-dependencies.mjs ./scripts/build-runtime-ops-dependencies.mjs
RUN node scripts/build-runtime-ops-dependencies.mjs /app/node_modules /app/runtime-ops-node_modules

FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS builder

WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .

ARG NEXT_PUBLIC_ENTRA_TENANT_ID
ARG NEXT_PUBLIC_ENTRA_CLIENT_ID
ARG NEXT_PUBLIC_PIPELINE_API_SCOPE
ARG NEXT_PUBLIC_PIPELINE_AUTH_REQUIRED=true
ARG NEXT_PUBLIC_PIPELINE_DESKTOP_ENABLED=false
ARG NEXT_PUBLIC_PIPELINE_PERSONA_DEMO=false
ARG NEXT_PUBLIC_PIPELINE_DEMO_URL
ARG PIPELINE_DEPLOYMENT_ID

ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_PUBLIC_ENTRA_TENANT_ID=${NEXT_PUBLIC_ENTRA_TENANT_ID} \
    NEXT_PUBLIC_ENTRA_CLIENT_ID=${NEXT_PUBLIC_ENTRA_CLIENT_ID} \
    NEXT_PUBLIC_PIPELINE_API_SCOPE=${NEXT_PUBLIC_PIPELINE_API_SCOPE} \
    NEXT_PUBLIC_PIPELINE_AUTH_REQUIRED=${NEXT_PUBLIC_PIPELINE_AUTH_REQUIRED} \
    NEXT_PUBLIC_PIPELINE_DESKTOP_ENABLED=${NEXT_PUBLIC_PIPELINE_DESKTOP_ENABLED} \
    NEXT_PUBLIC_PIPELINE_PERSONA_DEMO=${NEXT_PUBLIC_PIPELINE_PERSONA_DEMO} \
    NEXT_PUBLIC_PIPELINE_DEMO_URL=${NEXT_PUBLIC_PIPELINE_DEMO_URL} \
    PIPELINE_DEPLOYMENT_ID=${PIPELINE_DEPLOYMENT_ID}

RUN --mount=type=secret,id=next_server_actions_encryption_key,required=true \
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY="$(cat /run/secrets/next_server_actions_encryption_key)" npm run build

FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000

RUN apk add --no-cache postgresql16-client font-noto \
  && addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/database ./database
COPY --from=builder --chown=nextjs:nodejs /app/scripts ./scripts
COPY --from=dependencies --chown=nextjs:nodejs /app/runtime-ops-node_modules ./node_modules

USER nextjs
EXPOSE 3000

RUN node scripts/check-ocr-runtime.mjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health/live').then((response)=>{if(!response.ok)process.exit(1)}).catch(()=>process.exit(1))"]

CMD ["node", "server.js"]

# Only the authenticated workshop gateway is exposed. Its separate practice
# processes keep the existing loopback-only persona and data-isolation guards.
FROM runtime AS workshop
ARG NEXT_PUBLIC_PIPELINE_PERSONA_DEMO=false
ARG NEXT_PUBLIC_PIPELINE_AUTH_REQUIRED=true
RUN test "$NEXT_PUBLIC_PIPELINE_PERSONA_DEMO" = true && test "$NEXT_PUBLIC_PIPELINE_AUTH_REQUIRED" = false
COPY --from=builder --chown=nextjs:nodejs /app/shared/persona-demo-config.mjs ./shared/persona-demo-config.mjs
USER root
RUN chown -R root:root /app && mkdir -p /app/.data/persona-demo-workshop && chown -R nextjs:nodejs /app/.data
USER nextjs
ENV WORKSHOP_SERVER_ENTRY=/app/server.js \
    WORKSHOP_DATA_ROOT=/app/.data/persona-demo-workshop
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3001/healthz').then((response)=>{if(!response.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "scripts/workshop-gateway.mjs"]

# Keep the existing default image and production deployment command unchanged.
FROM runtime AS production
