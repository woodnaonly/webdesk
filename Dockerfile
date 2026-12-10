# syntax=docker/dockerfile:1

ARG RUST_VERSION=1.99.0

# ==============================================================================
# Stage 1: Build Frontend SPA (Node 22 + Corepack auto-detected pnpm workspace)
# ==============================================================================
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS frontend-builder

WORKDIR /workspace
ENV PNPM_HOME="/pnpm" \
    PATH="/pnpm:$PATH" \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

RUN corepack enable

# Copy workspace topology manifests first so Corepack auto-reads `packageManager`
# from package.json (no hardcoded pnpm version drift) and maximizes dependency cache hits
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY frontend/package.json ./frontend/package.json
COPY extension/package.json ./extension/package.json
COPY packages/shared/package.json ./packages/shared/package.json
RUN --mount=type=cache,id=corepack-cache,target=/root/.cache/node/corepack \
    corepack install

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter webdesk-frontend... install --frozen-lockfile --store-dir=/pnpm/store

COPY docs/presets.json ./docs/presets.json
COPY scripts/sync-boot-presets.mjs ./scripts/sync-boot-presets.mjs
COPY packages/shared ./packages/shared
COPY frontend ./frontend
RUN node scripts/sync-boot-presets.mjs --check \
    && pnpm --filter webdesk-frontend build

# ==============================================================================
# Stage 2: Build Rust Backend Binary (Pinned Rust + BuildKit Cargo registry cache)
# ==============================================================================
FROM rust:${RUST_VERSION}-bookworm AS backend-builder

WORKDIR /workspace

# Layer 1: Pre-compile and cache third-party crate dependencies
COPY backend/Cargo.toml backend/Cargo.lock ./backend/
WORKDIR /workspace/backend
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=cargo-git,target=/usr/local/cargo/git \
    mkdir -p src \
    && printf 'fn main() {}\n' > src/main.rs \
    && : > src/lib.rs \
    && cargo build --release --locked \
    && rm -rf src \
        target/release/.fingerprint/webdesk-backend* \
        target/release/.fingerprint/webdesk_backend* \
        target/release/deps/webdesk-backend* \
        target/release/deps/webdesk_backend* \
        target/release/deps/libwebdesk_backend* \
        target/release/webdesk-backend*

# Layer 2: Compile actual backend source (backend/src/seed.rs embeds ../../docs/presets.json & backend/src/ops.rs embeds ../../.env.example)
WORKDIR /workspace
COPY docs/presets.json ./docs/presets.json
COPY .env.example ./.env.example
COPY backend/migrations ./backend/migrations
COPY backend/src ./backend/src

WORKDIR /workspace/backend
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=cargo-git,target=/usr/local/cargo/git \
    cargo build --release --locked \
    && mkdir -p /workspace/runtime-data/uploads /workspace/runtime-data/.uploads_tmp /workspace/rootless-etc \
    && chmod 755 /workspace/runtime-data /workspace/runtime-data/uploads /workspace/runtime-data/.uploads_tmp \
    && printf 'root:x:0:0:root:/root:/sbin/nologin\nwebdesk:x:1000:1000:WebDesk:/app:/sbin/nologin\nnobody:x:65534:65534:nobody:/nonexistent:/sbin/nologin\n' > /workspace/rootless-etc/passwd \
    && printf 'root:x:0:\nwebdesk:x:1000:\nnobody:x:65534:\n' > /workspace/rootless-etc/group \
    && chmod 644 /workspace/rootless-etc/passwd /workspace/rootless-etc/group

# ==============================================================================
# Stage 3: Strictly Non-Root Distroless Runtime (Kubernetes / Zero-Shell / Hadolint DL3002)
# Based on gcr.io/distroless/cc-debian12:nonroot (glibc + libgcc_s + CA certs + tzdata, no shell).
# Pre-create & chown `./data` to `1000:1000` on host or configure fsGroup: 1000 in Kubernetes.
# Build explicitly with: `docker build --target runtime-rootless .`
# ==============================================================================
FROM gcr.io/distroless/cc-debian12:nonroot AS runtime-rootless

WORKDIR /app

COPY --from=backend-builder --chown=0:0 /workspace/rootless-etc/passwd /etc/passwd
COPY --from=backend-builder --chown=0:0 /workspace/rootless-etc/group /etc/group
COPY --from=backend-builder --chown=1000:1000 /workspace/runtime-data /app/data
COPY --from=backend-builder --chown=1000:1000 /workspace/backend/target/release/webdesk-backend /app/webdesk-backend
COPY --from=frontend-builder --chown=1000:1000 /workspace/frontend/dist /app/frontend-dist

ENV HOME=/app \
    HOST=0.0.0.0 \
    PORT=3000 \
    WEBDESK_ENV=production \
    DEV_MODE=false \
    FRONTEND_DIST_DIR=/app/frontend-dist \
    DATABASE_URL=sqlite:/app/data/webdesk.db?mode=rwc \
    UPLOAD_DIR=/app/data/uploads \
    RUST_LOG=info

EXPOSE 3000

USER 1000:1000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["/app/webdesk-backend", "--healthcheck"]

ENTRYPOINT ["/app/webdesk-backend"]
CMD []

# ==============================================================================
# Stage 4 (Default): Production Runtime (Debian Bookworm Slim + setpriv drop to 1000:1000)
# Kept as the final stage so plain `docker build .` works seamlessly with default
# non-chowned host bind mounts while dropping root privileges before exec.
# Note: `docs/presets.json` is already embedded inside `webdesk-backend` at compile time.
# ==============================================================================
FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 1000 webdesk \
    && useradd -m -u 1000 -g webdesk -s /usr/sbin/nologin webdesk \
    && mkdir -p /app/data/uploads /app/data/.uploads_tmp \
    && chown -R webdesk:webdesk /app

WORKDIR /app

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
    && chmod 755 /usr/local/bin/docker-entrypoint.sh

COPY --from=backend-builder --chown=webdesk:webdesk /workspace/backend/target/release/webdesk-backend /app/webdesk-backend
COPY --from=frontend-builder --chown=webdesk:webdesk /workspace/frontend/dist /app/frontend-dist

ENV HOST=0.0.0.0 \
    PORT=3000 \
    WEBDESK_ENV=production \
    DEV_MODE=false \
    FRONTEND_DIST_DIR=/app/frontend-dist \
    DATABASE_URL=sqlite:/app/data/webdesk.db?mode=rwc \
    UPLOAD_DIR=/app/data/uploads \
    RUST_LOG=info

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["sh", "-c", "if [ \"$(id -u)\" = \"0\" ]; then exec setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- /app/webdesk-backend --healthcheck; else exec /app/webdesk-backend --healthcheck; fi"]

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["/app/webdesk-backend"]
