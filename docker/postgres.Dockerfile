# Preserve the existing PostgreSQL 17 Alpine volume layout and locale.
FROM postgres:17-alpine AS builder
RUN apk add --no-cache build-base
ADD --checksum=sha256:69f4019389af05dc1c9548deb8628e62878e6e207c03907f2b8af2016472cdaa https://codeload.github.com/pgvector/pgvector/tar.gz/refs/tags/v0.8.2 /tmp/pgvector.tar.gz
RUN tar -xzf /tmp/pgvector.tar.gz -C /tmp && cd /tmp/pgvector-0.8.2 \
    && make OPTFLAGS="" with_llvm=no \
    && make install with_llvm=no DESTDIR=/build

FROM postgres:17-alpine
COPY --from=builder /build/ /
