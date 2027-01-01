# syntax=docker/dockerfile:1.7

FROM oven/bun:1-slim AS ui-builder

WORKDIR /src
COPY web/package.json web/bun.lock ./web/
RUN bun install --cwd /src/web --frozen-lockfile

COPY web ./web
COPY scripts/embed_ui.ts ./scripts/embed_ui.ts
COPY pkg/hub/src/engine.blood ./pkg/hub/src/engine.blood

RUN mkdir -p /src/pkg/hub/src && \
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
COPY workspace.blood package.lock config.example.toml ./
COPY deploy ./deploy
COPY pkg ./pkg
COPY --from=ui-builder /src/pkg/hub/src/ui_assets.blood ./pkg/hub/src/ui_assets.blood

RUN blood check && \
    blood lint && \
    blood test && \
    blood build fleet_hub.main -o /usr/local/bin/fleet-hub && \
    blood build fleet_agent.main -o /usr/local/bin/fleet-agent

FROM debian:trixie-slim AS runtime-agent

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd --gid 11095 fleethub && \
    useradd --uid 11095 --gid 11095 --home-dir /var/lib/fleet-agent --shell /usr/sbin/nologin fleethub && \
    mkdir -p /usr/local/bin /var/lib/fleet-agent && \
    chown 11095:11095 /var/lib/fleet-agent && \
    chmod 0750 /var/lib/fleet-agent

COPY --from=builder --chmod=0755 /usr/local/bin/fleet-agent /usr/local/bin/fleet-agent

LABEL org.opencontainers.image.title="fleet-agent" \
      org.opencontainers.image.description="Lightweight fleet-hub collector and remote query CLI" \
      org.opencontainers.image.source="https://github.com/syz51/fleet-hub"

USER 11095:11095
WORKDIR /var/lib/fleet-agent

ENTRYPOINT ["/usr/local/bin/fleet-agent"]
CMD ["--help"]

FROM debian:trixie-slim AS runtime-hub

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

# Default final stage preserves backward-compatible `docker build .` behavior.
FROM runtime-hub AS runtime
