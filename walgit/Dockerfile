# The upstream context is pinned in compose.yaml. Reuse its web assets and build cache.
FROM node:24-bookworm-slim AS web
RUN corepack enable && corepack prepare pnpm@10 --activate
WORKDIR /src/web
COPY --from=upstream /web/package.json /web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY --from=upstream /web/ ./
RUN pnpm run build && test -f dist/index.html && test -f dist/repos.js

FROM rust:1.97-trixie AS build
RUN apt-get update && apt-get install -y --no-install-recommends protobuf-compiler libprotobuf-dev pkg-config cmake perl python3 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY --from=upstream /Cargo.toml /Cargo.lock /rust-toolchain.toml ./
COPY --from=upstream /crates ./crates
COPY --from=web /src/web/dist ./web/dist
ENV WALGIT_BUILD_SHA=80e9a20b29e29aefd16a4dae6f8e274cce85cca5-swarm
COPY mission.patch import.patch .
RUN git apply --check mission.patch import.patch && git apply mission.patch import.patch
COPY guard.c .
RUN cc -O2 -Wall -Werror guard.c -o /usr/local/bin/swarm-git
COPY policy.json swarm.rs research.rs research-tests.json crates/walgit-server/src/
ARG PROFILE=dev
ARG CONTRACT_TESTS=0
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/src/target,sharing=locked \
    set -eu; if [ "$CONTRACT_TESTS" = 1 ]; then cargo test --locked -p walgit-server --lib -- --include-ignored; fi; \
    cargo build --locked --profile "$PROFILE" -p walgit-cli -p walgit-server; \
    if [ "$PROFILE" = dev ]; then PROFILE=debug; fi; \
    install -D target/"$PROFILE"/walgit /out/bin/walgit; \
    install -D target/"$PROFILE"/walgit-server /out/bin/walgit-server

FROM debian:trixie-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends git git-lfs coreutils ca-certificates tini curl \
    && rm -rf /var/lib/apt/lists/* \
    && git --version
RUN useradd --uid 1000 --create-home --shell /bin/sh walgit \
    && mkdir -p /etc/walgit /var/lib/walgit && chown walgit:walgit /var/lib/walgit
COPY --from=build /out/bin/walgit /out/bin/walgit-server /usr/local/bin/swarm-git /usr/local/bin/
COPY --from=upstream /LICENSE /usr/local/share/walgit-LICENSE
COPY check-sandbox.sh /usr/local/share/check-sandbox.sh
ENV RUST_LOG=info WALGIT_CONFIG=/etc/walgit/walgit.toml WALGIT__CACHE__DIR=/var/lib/walgit
USER walgit
WORKDIR /home/walgit
EXPOSE 8080
ENTRYPOINT ["tini", "--", "walgit"]
CMD ["serve"]

FROM runtime AS production
COPY cloud.toml /etc/walgit/cloud.toml
COPY cloud.sh /usr/local/share/cloud.sh
ENTRYPOINT ["tini", "--", "sh", "/usr/local/share/cloud.sh"]

FROM runtime AS development
