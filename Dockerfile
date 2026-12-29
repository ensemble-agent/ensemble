ARG NODE_IMAGE=node:24-bookworm-slim
ARG DOCKER_CLI_IMAGE=docker:cli
FROM ${DOCKER_CLI_IMAGE} AS docker-cli

FROM ${NODE_IMAGE} AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.server.json vite.config.ts index.html ./
COPY public ./public
COPY shared ./shared
COPY server ./server
COPY src ./src
RUN npm run build

FROM ${NODE_IMAGE} AS runner
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    git \
    tar \
    unzip \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=builder /app/dist ./dist
COPY docker/seccomp-acp-sandbox.json ./docker/seccomp-acp-sandbox.json

ENV NODE_ENV=production
ENV PORT=3001
ENV DOCKER_HOST=unix:///var/run/docker.sock

EXPOSE 3001
CMD ["node", "dist/server/index.js"]
