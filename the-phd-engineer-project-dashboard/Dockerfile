# The PhD Engineer dashboard — the image Cloud Run serves.
#
#   docker build -t phd-engineer .          (or: gcloud run deploy --source . — see deploy/deploy.sh)
#
# Three stages, so the final image carries only what the server needs at run time:
# Next's `standalone` output (next.config.ts) is the traced server plus the handful of
# node_modules it really imports — about a tenth of a full install.

# ── 1. dependencies ───────────────────────────────────────────────────────────────────────
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ── 2. build ──────────────────────────────────────────────────────────────────────────────
FROM node:22-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The build reads no data: every page that shows data is rendered per request. PHD_MODE=local
# keeps the build from looking for cloud credentials it does not need.
RUN PHD_MODE=local npm run build

# ── 3. run ────────────────────────────────────────────────────────────────────────────────
FROM node:22-slim AS run
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PHD_MODE=hosted \
    HOSTNAME=0.0.0.0 \
    PORT=8080
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
# Not root: nothing here needs to write outside /tmp (scratch files go to /tmp/phd-data).
USER node
EXPOSE 8080
CMD ["node", "server.js"]
