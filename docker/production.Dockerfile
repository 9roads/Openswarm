FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY cli/go.mod cli/go.sum cli/go.sh cli/toolchain.sh cli/
RUN npm run cli:tools
COPY . .
# Code generation needs valid development settings, never a production key.
RUN cp .env.example .env && node ace generate:key && npm run build \
    && rm -f .env && test ! -f build/.env

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 LOG_LEVEL=info SESSION_DRIVER=cookie
COPY --from=build /app/build/package*.json ./
RUN npm ci --omit=dev --no-fund --no-audit && npm cache clean --force
COPY --from=build /app/build ./
USER node
CMD ["node", "bin/server.js"]
