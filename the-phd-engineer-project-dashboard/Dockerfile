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
# The request-body guard Node loads before Next's server (server/README.md). Next's own copy of a
# request body is filled before the proxy decides, and held until the upload ends. The guard caps it
# at the path's limit (413, connection closed). When the proxy refuses an upload that is still
# arriving, the guard has the answer sent at once and closes the connection 500 ms later, which is
# when that copy is let go. A refused body that has fully arrived keeps its connection.
COPY --from=build --chown=node:node /app/server ./server
# Not root: nothing here needs to write outside /tmp (scratch files go to /tmp/phd-data).
USER node
EXPOSE 8080
CMD ["node", "--require", "./server/bodyGuard.cjs", "server.js"]
