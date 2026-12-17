FROM node:24-bookworm-slim
WORKDIR /app
RUN mkdir tmp && chown node:node /app tmp
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY --chown=node:node . .
CMD ["sh", "docker/app.sh"]
