# syntax=docker/dockerfile:1

ARG RUST_VERSION=1.99.0

# ==============================================================================
# Stage 1: Build Frontend SPA (Node 22 + pnpm 10 workspace frozen lockfile)
# ==============================================================================
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS frontend-builder

WORKDIR /workspace
ENV PNPM_HOME="/pnpm" \
    PATH="/pnpm:$PATH"
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate

# Copy workspace topology manifests first to maximize dependency layer cache hits
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY frontend/package.json ./frontend/package.json
COPY extension/package.json ./extension/package.json
COPY packages/shared/package.json ./packages/shared/package.json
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

# Layer 2: Compile actual backend source (backend/src/seed.rs embeds ../../docs/presets.json)
WORKDIR /workspace
COPY docs/presets.json ./docs/presets.json
COPY backend/migrations ./backend/migrations
COPY backend/src ./backend/src

WORKDIR /workspace/backend
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=cargo-git,target=/usr/local/cargo/git \
    cargo build --release --locked

# ==============================================================================
# Stage 3: Minimal Production Runtime (Debian Bookworm Slim, non-root execution)
# ==============================================================================
FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 1000 webdesk \
    && useradd -m -u 1000 -g webdesk -s /usr/sbin/nologin webdesk \
    && mkdir -p /app/data/uploads \
    && chown -R webdesk:webdesk /app

WORKDIR /app

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
    && chmod 755 /usr/local/bin/docker-entrypoint.sh

COPY --chown=webdesk:webdesk docs/presets.json /app/presets.json
COPY --from=backend-builder --chown=webdesk:webdesk /workspace/backend/target/release/webdesk-backend /app/webdesk-backend
COPY --from=frontend-builder --chown=webdesk:webdesk /workspace/frontend/dist /app/frontend-dist

ENV HOST=0.0.0.0 \
    PORT=3000 \
    WEBDESK_ENV=production \
    DEV_MODE=false \
    FRONTEND_DIST_DIR=/app/frontend-dist \
    PRESETS_PATH=/app/presets.json \
    DATABASE_URL=sqlite:/app/data/webdesk.db?mode=rwc \
    UPLOAD_DIR=/app/data/uploads \
    RUST_LOG=info

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["sh", "-c", "if [ \"$(id -u)\" = \"0\" ]; then exec setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- /app/webdesk-backend --healthcheck; else exec /app/webdesk-backend --healthcheck; fi"]

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["/app/webdesk-backend"]
