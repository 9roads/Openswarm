FROM node:24-bookworm-slim
WORKDIR /app
# The workspace tests create local Git repositories in this development image.
RUN apt-get update && apt-get install -y --no-install-recommends git curl xz-utils ca-certificates build-essential \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir tmp && chown node:node /app tmp
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY --chown=node:node cli/go.mod cli/go.sum cli/go.sh cli/toolchain.sh cli/
RUN npm run cli:tools
COPY --chown=node:node . .
# Warm the cross-compiler cache before the development health check.
RUN node --import=@poppinss/ts-exec --input-type=module -e "import assemble from './cli/release.ts'; assemble()"
CMD ["sh", "docker/app.sh"]
