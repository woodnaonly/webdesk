# ==============================================================================
# Stage 1: Build Frontend SPA (Node 22 + pnpm 10)
# ==============================================================================
FROM node:22-bookworm-slim AS frontend-builder

WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@10 --activate

COPY pnpm-workspace.yaml package.json ./
COPY frontend/package.json frontend/pnpm-lock.yaml ./frontend/
RUN pnpm --filter ./frontend install --no-frozen-lockfile

COPY docs/presets.json ./docs/presets.json
COPY frontend/ ./frontend/
RUN pnpm --dir frontend build

# ==============================================================================
# Stage 2: Build Rust Backend Binary (Rust 1 stable on Debian Bookworm)
# ==============================================================================
FROM rust:1-bookworm AS backend-builder

WORKDIR /workspace

# Note: backend/src/seed.rs embeds ../../docs/presets.json at compile time
COPY docs/presets.json ./docs/presets.json
COPY backend/Cargo.toml backend/Cargo.lock ./backend/
COPY backend/migrations ./backend/migrations
COPY backend/src ./backend/src

WORKDIR /workspace/backend
RUN cargo build --release

# ==============================================================================
# Stage 3: Minimal Production Runtime (Debian Bookworm Slim, non-root user)
# ==============================================================================
FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 1000 webdesk \
    && useradd -m -u 1000 -g webdesk -s /usr/sbin/nologin webdesk

WORKDIR /app

# Backend defaults PRESETS_PATH to ../docs/presets.json; relative to /app this resolves to /docs/presets.json
COPY --chown=webdesk:webdesk docs/presets.json /docs/presets.json
COPY --chown=webdesk:webdesk backend/migrations /app/migrations
COPY --from=backend-builder --chown=webdesk:webdesk /workspace/backend/target/release/webdesk-backend /app/webdesk-backend
COPY --from=frontend-builder --chown=webdesk:webdesk /workspace/frontend/dist /app/frontend-dist

RUN mkdir -p /app/data/uploads && chown -R webdesk:webdesk /app /docs

ENV HOST=0.0.0.0 \
    PORT=3000 \
    WEBDESK_ENV=production \
    DEV_MODE=false \
    FRONTEND_DIST_DIR=/app/frontend-dist \
    PRESETS_PATH=../docs/presets.json \
    DATABASE_URL=sqlite:/app/data/webdesk.db?mode=rwc \
    UPLOAD_DIR=/app/data/uploads \
    RUST_LOG=info

USER webdesk

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:3000/api/v1/health || exit 1

CMD ["/app/webdesk-backend"]
