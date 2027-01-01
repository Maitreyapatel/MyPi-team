# MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
# SPDX-License-Identifier: BUSL-1.1
# Ready images are at ghcr.io/maitreyapatel/mypi-team. To build your own from this code:
#   docker build -t mypi-team .
FROM --platform=$BUILDPLATFORM node:24.22.0-slim AS build
WORKDIR /src
RUN npm install --global pnpm@10.34.7
COPY package.json ./
COPY scripts scripts
COPY server server
RUN node scripts/build.mjs && mkdir /data

# An exact Node: the same release always runs on the same one.
FROM node:24.22.0-slim
ENV NODE_ENV=production MYPI_SERVER_DIR=/data MYPI_SERVER_HOST=0.0.0.0 PATH=/opt/mypi-team/bin:/usr/local/bin:/usr/bin:/bin
COPY LICENSE THIRD_PARTY_NOTICES.md /opt/mypi-team/
COPY bin /opt/mypi-team/bin
COPY --from=build /src/.local/platform /opt/mypi-team/platform
COPY --from=build --chown=node:node /data /data
USER node
VOLUME /data
EXPOSE 8420
# The port the server listens on: PORT, as `start` reads it, else 8420.
HEALTHCHECK --interval=30s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8420)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["mypi-team", "start"]
