FROM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base

FROM base AS dependencies
WORKDIR /home/node
USER 1000:1000
COPY --chown=1000:1000 package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS clean-base
RUN apk add --no-cache --repository=https://dl-cdn.alpinelinux.org/alpine/v3.25/main \
    busybox=1.38.0-r13 busybox-binsh=1.38.0-r13 ssl_client=1.38.0-r13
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
