# Mind in un contenitore. Come si costruisce e si avvia: compose.yaml, e INSTALLAZIONE.md in «Con Docker».
FROM node:24-bookworm-slim

# I programmi per le anteprime: senza libvips-tools le foto degli iPhone non ne avrebbero.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libvips-tools libheif-examples ffmpeg poppler-utils \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/nass
COPY package.json ./
COPY src src
COPY admin admin

# `docker compose exec nass nass stato`, come su un computer senza Docker. I permessi, perché la cartella può essere stata scaricata da chi li tiene stretti.
RUN chmod -R u=rwX,go=rX /opt/nass \
 && printf '#!/bin/sh\nexec node /opt/nass/src/cli.ts "$@"\n' > /usr/local/bin/nass && chmod 755 /usr/local/bin/nass \
 && install -d -o node -g node -m 700 /dati

# NASS_DOCKER: da qui dentro i dischi del computer non si possono gestire, e la pagina «Dischi» lo dice.
ENV NASS_DATA_DIR=/dati NASS_DOCKER=1 NODE_OPTIONS=--disable-warning=ExperimentalWarning
USER node
VOLUME /dati
EXPOSE 8443

HEALTHCHECK --interval=60s --timeout=10s --start-period=30s CMD ["node", "-e", "require('node:https').get({ host: '127.0.0.1', port: process.env.NASS_PORT || 8443, path: '/api/v1/info', rejectUnauthorized: false }, (res) => process.exit(res.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"]

CMD ["node", "src/main.ts"]
