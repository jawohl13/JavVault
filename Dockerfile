# JavVault without subtitles and without opening players on the PC. See docker-compose.yml.
FROM node:22-bookworm AS deps
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile

FROM deps AS web
COPY assets assets
COPY server server
COPY web web
RUN pnpm build

# docker build --target test .   runs the server's tests on Linux
FROM web AS test
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg
RUN chown node:node server server/node_modules
USER node
RUN cd server && node_modules/.bin/vitest run

FROM deps AS server
RUN rm -rf node_modules server/node_modules web \
  && pnpm install --frozen-lockfile --filter @jav-vr/server

FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=server /app ./
COPY server/src server/src
COPY --from=web /app/web/dist web/dist
RUN mkdir /config && chown node:node /config
ENV NODE_ENV=production JAVVR_CONFIG_DIR=/config JAVVR_HOST=0.0.0.0
USER node
VOLUME /config
EXPOSE 8737 8738
WORKDIR /app/server
HEALTHCHECK --interval=30s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.JAVVR_PORT||8737)+'/api/setup').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--import", "tsx", "src/cli/serve.ts"]
