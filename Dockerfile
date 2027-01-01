# syntax=docker/dockerfile:1.7

FROM oven/bun:1-slim AS ui-builder

WORKDIR /src
COPY web/package.json web/bun.lock ./web/
RUN bun install --cwd /src/web --frozen-lockfile

COPY web ./web
COPY scripts/embed_ui.ts ./scripts/embed_ui.ts

RUN mkdir -p /src/src && \
    bun run --cwd /src/web typecheck && \
    bun run --cwd /src/web lint && \
    bun run --cwd /src/web test && \
    bun run --cwd /src/web build:embed

FROM debian:trixie-slim AS builder

ARG BLOOD_VERSION=0.0.27
ENV DEBIAN_FRONTEND=noninteractive
ENV BLOOD_CPU=generic

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates clang curl git tar gzip && \
    rm -rf /var/lib/apt/lists/* && \
    curl -fsSL https://blood-lang.org/install.sh | sh -s -- --version "${BLOOD_VERSION}"

ENV PATH="/root/.blood/bin:${PATH}"

WORKDIR /src
COPY package.blood package.lock config.example.toml ./
COPY deploy ./deploy
COPY src ./src
COPY --from=ui-builder /src/src/ui_assets.blood ./src/ui_assets.blood

RUN blood check && \
    blood lint && \
    blood test && \
    blood build -o /usr/local/bin/fleet-hub

FROM debian:trixie-slim AS runtime

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd --gid 11095 fleethub && \
    useradd --uid 11095 --gid 11095 --home-dir /var/lib/fleet-hub --shell /usr/sbin/nologin fleethub && \
    mkdir -p /usr/local/bin /var/lib/fleet-hub && \
    chown 11095:11095 /var/lib/fleet-hub && \
    chmod 0750 /var/lib/fleet-hub

COPY --from=builder --chmod=0755 /usr/local/bin/fleet-hub /usr/local/bin/fleet-hub

LABEL org.opencontainers.image.title="fleet-hub" \
      org.opencontainers.image.description="Centralized fleet observability hub with anomaly-only UI" \
      org.opencontainers.image.source="https://github.com/syz51/fleet-hub"

USER 11095:11095
WORKDIR /var/lib/fleet-hub
EXPOSE 9490

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["curl", "-fsS", "http://127.0.0.1:9490/v1/healthz"]

ENTRYPOINT ["/usr/local/bin/fleet-hub"]
CMD ["serve", "--bind", "0.0.0.0", "--port", "9490", "--db", "/var/lib/fleet-hub/fleet-hub.db"]
