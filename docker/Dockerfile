FROM node:24-bookworm-slim
WORKDIR /app
# The workspace tests create local Git repositories in this development image.
RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir tmp && chown node:node /app tmp
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY --chown=node:node . .
CMD ["sh", "docker/app.sh"]
