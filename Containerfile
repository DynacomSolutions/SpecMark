FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base

FROM base AS dependencies
WORKDIR /home/node
USER 1000:1000
COPY --chown=1000:1000 package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS runtime
WORKDIR /opt/specmark
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173
COPY --from=dependencies --chown=0:0 /home/node/node_modules ./node_modules/
COPY package.json index.html favicon.svg manifest.webmanifest icon-192.png icon-512.png THIRD_PARTY_NOTICES.md ./
COPY server/ ./server/
COPY src/ ./src/
COPY docs/ ./docs/
USER 1000:1000
# Validate the packaged production asset graph without opening a listener or connecting to services.
RUN node --input-type=module -e "\
    import '@aws-sdk/client-s3'; \
    import './server/index.js'; \
    import './server/storage/postgres.js'; \
    import './server/storage/sqlite.js'; \
    import './src/scenarios.js'; \
    import { createHttpServer } from './server/http.js'; \
    await createHttpServer({ env: { NODE_ENV: 'production', SPECMARK_ORIGIN: 'https://specmark.invalid' } });"
EXPOSE 4173
STOPSIGNAL SIGTERM
CMD ["node", "server/index.js"]
