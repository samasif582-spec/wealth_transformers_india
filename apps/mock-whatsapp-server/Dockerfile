# ── Stage 1: builder ──────────────────────────────────────────────────────────
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
COPY apps/mock-whatsapp-server/package*.json ./apps/mock-whatsapp-server/
RUN npm ci --workspace=apps/mock-whatsapp-server

COPY apps/mock-whatsapp-server ./apps/mock-whatsapp-server
RUN npm run build --workspace=apps/mock-whatsapp-server

# Merge any workspace-nested dependencies into /app/node_modules for runner
RUN if [ -d /app/apps/mock-whatsapp-server/node_modules ]; then cp -af /app/apps/mock-whatsapp-server/node_modules/. /app/node_modules/; fi

# ── Stage 2: runner ───────────────────────────────────────────────────────────
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS runner
WORKDIR /app

# Install wget for container healthcheck
RUN apk add --no-cache wget

# Create non-root user for security
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/mock-whatsapp-server/dist ./apps/mock-whatsapp-server/dist
COPY --from=builder /app/apps/mock-whatsapp-server/package.json ./apps/mock-whatsapp-server/package.json
COPY --from=builder /app/package.json ./package.json

RUN chown -R appuser:appgroup /app

USER appuser

EXPOSE 4010

HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:4010/health || exit 1

CMD ["node", "apps/mock-whatsapp-server/dist/index.js"]
