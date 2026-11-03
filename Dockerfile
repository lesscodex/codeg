# Stage 1: Build Next.js static export
FROM node:24-alpine AS frontend
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# patchedDependencies in pnpm-workspace.yaml are applied during install.
COPY patches/ ./patches/
RUN pnpm install --frozen-lockfile
COPY src/ ./src/
COPY public/ ./public/
COPY next.config.ts tsconfig.json tsconfig.build.json postcss.config.mjs components.json ./
RUN pnpm build

# Stage 2: Build the pinned codex-acp adapter with the repository staging command
FROM node:24-bookworm-slim AS codex-acp
WORKDIR /app
COPY src-tauri/scripts/acp-adapter-versions.mjs \
     src-tauri/scripts/stage-codex-acp.mjs \
     src-tauri/scripts/
COPY src-tauri/crates/codeg-core/src/acp/registry.rs src-tauri/crates/codeg-core/src/acp/registry.rs
COPY src-tauri/vendor/codex-acp/package.json \
     src-tauri/vendor/codex-acp/package-lock.json \
     src-tauri/vendor/codex-acp/build.mjs \
     src-tauri/vendor/codex-acp/tsconfig.json \
     src-tauri/vendor/codex-acp/
COPY src-tauri/vendor/codex-acp/src/ src-tauri/vendor/codex-acp/src/
RUN node src-tauri/scripts/stage-codex-acp.mjs \
    --source-gitlink=8a97c3075eb3705846b013dcd5a6520d7adf0397

# Stage 3: Build the maintained pi-acp adapter from the pinned source branch
FROM node:24-bookworm-slim AS pi-acp
WORKDIR /app
COPY src-tauri/scripts/acp-adapter-versions.mjs \
     src-tauri/scripts/stage-pi-acp.mjs \
     src-tauri/scripts/
COPY src-tauri/crates/codeg-core/src/acp/registry.rs src-tauri/crates/codeg-core/src/acp/registry.rs
COPY src-tauri/vendor/pi-acp/package.json \
     src-tauri/vendor/pi-acp/package-lock.json \
     src-tauri/vendor/pi-acp/tsconfig.json \
     src-tauri/vendor/pi-acp/tsup.config.ts \
     src-tauri/vendor/pi-acp/
COPY src-tauri/vendor/pi-acp/src/ src-tauri/vendor/pi-acp/src/
RUN node src-tauri/scripts/stage-pi-acp.mjs \
    --source-gitlink=922aa67fc2208b8a4d56aa9a29394434234b1b30

# Stage 4: Build the maintained OpenCode ACP adapter from official source
FROM oven/bun:1.4.4 AS opencode-acp
WORKDIR /app
COPY src-tauri/scripts/acp-adapter-versions.mjs \
     src-tauri/scripts/stage-opencode-acp.mjs \
     src-tauri/scripts/
COPY src-tauri/crates/codeg-core/src/acp/registry.rs src-tauri/crates/codeg-core/src/acp/registry.rs
COPY src-tauri/vendor/opencode-acp/ src-tauri/vendor/opencode-acp/
RUN bun src-tauri/scripts/stage-opencode-acp.mjs \
    --source-gitlink=80b523ba64227772fff01ed97b43a37b828c2c2f

# Stage 5: Build Rust server binary + codeg-mcp companion + codeg-cli
FROM rust:slim-bookworm AS backend
RUN apt-get update && apt-get install -y pkg-config libssl-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /app/src-tauri
# The whole Cargo workspace: the server's package and the crates it is split
# into (`crates/`, `apps/`, `build_support/`).
COPY src-tauri/ ./
# codeg-mcp is the stdio MCP companion the runtime injects per session
# (see apps/codeg-mcp/src/companion.rs). It must ship next to codeg-server so
# `locate_codeg_mcp_binary()` finds it via the exe-sibling lookup. It and
# codeg-cli are workspace packages of their own, built in one invocation.
RUN cargo build --release --no-default-features --features server-bin --bin codeg-server \
 && cargo build --release -p codeg-mcp -p codeg-cli

# Stage 4: Runtime
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y \
    libsqlite3-0 \
    git \
    openssh-client \
    ca-certificates \
    curl \
    python3 \
    python3-pip \
    libicu72 \
    && rm -rf /var/lib/apt/lists/*
# libicu72: OfficeCLI ships as a self-contained binary with an embedded .NET
# runtime, which requires the system ICU library at startup. node:*-bookworm-slim
# bundles Node's own ICU statically and so does NOT install system libicu — without
# this, every `officecli` invocation aborts with "Couldn't find a valid ICU package
# installed on the system", breaking both skill sync and office file preview in the
# server/Docker mode. The version (72) is pinned to Debian bookworm; bump it to match
# if the base image moves to a newer Debian release (e.g. trixie ships libicu76).

COPY --from=backend /app/src-tauri/target/release/codeg-server /usr/local/bin/codeg-server
COPY --from=backend /app/src-tauri/target/release/codeg-mcp /usr/local/bin/codeg-mcp
# codeg-cli: `docker exec <container> codeg-cli run …` finds this server through
# its discovery file under CODEG_DATA_DIR (/data/cli).
COPY --from=backend /app/src-tauri/target/release/codeg-cli /usr/local/bin/codeg-cli
COPY --from=codex-acp /app/src-tauri/build/staging/codex-acp /opt/codeg/codex-acp
COPY --from=pi-acp /app/src-tauri/build/staging/pi-acp /opt/codeg/pi-acp
COPY --from=opencode-acp /app/src-tauri/build/staging/opencode-acp /opt/codeg/opencode-acp
COPY --from=frontend /app/out /app/web

ENV CODEG_STATIC_DIR=/app/web
ENV CODEG_DATA_DIR=/data
ENV CODEG_PORT=3080
ENV CODEG_HOST=0.0.0.0
ENV SHELL=/bin/bash
# In-place self-update markers: tells the running server it is a container
# (for the post-upgrade "also pull the image" hint) and how long the
# supervisor waits before relaunching the worker after an upgrade.
ENV CODEG_RUNTIME=docker
ENV CODEG_RESTART_DELAY_MS=2000

EXPOSE 3080
# Port bridge for dev servers (CODEG_BRIDGE_PORTS; default CODEG_PORT+1..+10).
# Not needed when CODEG_BRIDGE_HOST_PATTERN names the dev servers by hostname
# instead: those answer on 3080, and no range has to be guessed in advance.
EXPOSE 3081-3090
VOLUME /data

# Run under the built-in supervisor (PID 1) so an in-place upgrade can swap
# the binary and have the worker relaunched without stopping the container.
CMD ["codeg-server", "--supervise"]
