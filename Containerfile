FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base

FROM base AS dependencies
WORKDIR /home/node
USER 1000:1000
COPY --chown=1000:1000 package.json package-lock.json ./
COPY --chown=1000:1000 vendor/ ./vendor/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS clean-base
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/corepack \
    && test ! -e /usr/local/lib/node_modules/npm \
    && test ! -e /usr/local/lib/node_modules/corepack \
    && test ! -e /opt/yarn-* \
    && test ! -e /usr/local/bin/npm \
    && test ! -e /usr/local/bin/npx \
    && test ! -e /usr/local/bin/yarn \
    && test ! -e /usr/local/bin/yarnpkg \
    && test ! -e /usr/local/bin/corepack

FROM scratch AS runtime
COPY --from=clean-base / /
WORKDIR /opt/specmark
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_ENV=production HOST=0.0.0.0 PORT=4173
COPY --from=dependencies --chown=0:0 /home/node/node_modules ./node_modules/
COPY --chown=0:0 vendor/ ./vendor/
COPY --chown=0:0 package.json index.html favicon.svg manifest.webmanifest icon-192.png icon-512.png THIRD_PARTY_NOTICES.md ./
COPY --chown=0:0 server/ ./server/
COPY --chown=0:0 src/ ./src/
COPY --chown=0:0 docs/ ./docs/
USER 65532:65532
# Validate the packaged production asset graph without opening a listener or connecting to services.
RUN node --input-type=module -e "\
    import '@ergondev/agent-gateway'; \
    import '@anthropic-ai/claude-agent-sdk'; \
    import '@openai/codex-sdk'; \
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
