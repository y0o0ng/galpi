# syntax=docker/dockerfile:1

FROM node:24.16.0-bookworm-slim AS base

WORKDIR /app

FROM base AS dependencies

RUN apt-get update \
    && apt-get install -y --no-install-recommends g++ make python3 \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci \
    && npm cache clean --force

FROM dependencies AS test

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl perl python3-venv \
    && rm -rf /var/lib/apt/lists/*

COPY --chown=node:node . .
USER node
RUN bash scripts/setup-reels-tests.sh
RUN python3 -m venv /tmp/ledger-venv \
    && /tmp/ledger-venv/bin/python3 -m pip install --no-cache-dir -r lib/ledger/requirements.txt
ENV PATH="/tmp/ledger-venv/bin:${PATH}"
RUN CI=true npm test

FROM base AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tar tini \
    && rm -rf /var/lib/apt/lists/*

COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node . .

RUN mkdir -p /var/lib/galpi /vault /backups \
    && chown node:node /var/lib/galpi /vault /backups

ENV NODE_ENV=production \
    GALPI_DATA_DIR=/var/lib/galpi \
    VAULT_PATH=/vault \
    BACKUP_DIR=/backups \
    HOST=0.0.0.0 \
    PORT=3000

USER node
EXPOSE 3000

ENTRYPOINT ["tini", "--"]
CMD ["node", "server.js"]
