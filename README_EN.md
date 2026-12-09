<div align="center">

# WebDesk Cloud Desktop

**macOS / iPadOS-inspired Frosted-Glass Personal Cloud Desktop, Browser New Tab & High-Performance Self-Hosted Rust Suite**

[简体中文](README.md) | English

[![CI](https://github.com/woodnaonly/webdesk/actions/workflows/ci.yml/badge.svg)](https://github.com/woodnaonly/webdesk/actions/workflows/ci.yml)
[![GHCR](https://img.shields.io/badge/GHCR-ghcr.io%2Fwoodnaonly%2Fwebdesk-2496ED?logo=docker&logoColor=white)](https://github.com/woodnaonly/webdesk/pkgs/container/webdesk)
[![License: MIT](https://img.shields.io/badge/License-MIT-22C55E.svg)](LICENSE)
[![Node >= 22](https://img.shields.io/badge/Node-%3E%3D22-339933?logo=node.js&logoColor=white)](package.json)
[![Rust 1.99.0](https://img.shields.io/badge/Rust-1.99.0-CE422B?logo=rust&logoColor=white)](rust-toolchain.toml)

</div>

---

WebDesk is a full-stack personal cloud desktop and browser New Tab suite consisting of a **React 19 Web SPA**, a **Chrome / Edge Manifest V3 Extension**, and a **single-binary Rust (Axum + SQLite WAL) sync backend**. It works **local-first** out of the box with optional self-hosted cloud sync, packaged as a minimal hardened Docker image serving the API, SQLite WAL database, CSP-sandboxed `/uploads`, and frontend assets in one container.

## Key Features

- **Frosted-Glass Desktop & Multi-Size Tiles**: `1x1` / `2x1` / `1x2` / `2x2` / `4x2` tiles, multi-page workspace, drag-and-drop sorting & folder merging, customizable Dock, 4 themes (`light` / `dark` / `auto` / `sunset`), and double-click clock toggle for minimal mode.
- **In-Page Mini-Window Quick Peek**: Server-side `/api/v1/directory/check-embed` response header precheck lets you preview embeddable sites in floating windows and falls back gracefully to a new tab when blocked by `X-Frame-Options` / `CSP`.
- **10 Built-In Widgets & Productivity Tools**: Weather, To-Do, Sticky Notes, Pomodoro, Quick Translate, Streaming AI Assistant, World Clock, Countdown, Multi-Source Hotlist, and Daily Quote — plus JSON Formatter, QR Code Generator, Chrome Bookmarks Manager, Extension Manager, and a curated 17-category / 161-site directory.
- **AI Streaming Proxy & Encrypted Cloud Keys**: Proxies OpenAI-compatible SSE streams without browser CORS issues, encrypts synced API keys at rest with AES-256-GCM (never returned in plaintext), and supports local Ollama / LM Studio via explicit `AI_ALLOWED_LOCAL_PORTS` allowlisting.
- **Sign-In-Free 6-Character Quick Share**: Transfer sanitized desktop layouts across devices with expiring 6-character share codes (`15m` / `24h` / `7d`) stored in a dedicated watermark-protected `shares` table.
- **Production-Grade Security & Reliability**: Argon2id password hashing, instant multi-device revocation via `token_version`, self-service account deletion (`DELETE /api/v1/user/me`), DNS-level SSRF protection (`.no_proxy()` + FQDN trailing-dot stripping), upload magic-byte & deep SVG sanitization, optimistic-lock cloud sync, and grouped backup snapshots (`manual` / `auto` / `pre-restore` / `pre-reset`).

## Architecture

```text
┌───────────────────────────┐      ┌─────────────────────────────────────┐
│   Web SPA (React 19)      │      │   Chrome / Edge Extension (MV3)     │
│   Vite 6 + Tailwind v4    │      │   New Tab + Popup + Context Menu    │
└─────────────┬─────────────┘      └──────────────────┬──────────────────┘
              │          @webdesk/shared              │
              └───────────────────┬───────────────────┘
                                  ▼ HTTPS / REST / SSE
┌────────────────────────────────────────────────────────────────────────┐
│            WebDesk Rust Backend (Axum 0.8 + Tokio + SQLx 0.8)          │
│  • Serves SPA + CSP-sandboxed /uploads + embedded docs/presets.json    │
│  • Auth (Argon2id + HS256 JWT + token_version) + AES-256-GCM           │
│  • SafeDnsResolver SSRF Guard + Sharded Rate Limiters + Dual Caching   │
└─────────────────────────────────┬──────────────────────────────────────┘
                                  ▼ Local Disk (WAL Dual-Pool)
                   ┌──────────────────────────────┐
                   │   SQLite WAL (11 Core Tables) │
                   │   + ./data/uploads            │
                   └──────────────────────────────┘
```

---

## 30-Second Quick Start (Prebuilt GHCR Image)

The default `docker-compose.yml` pulls the official multi-architecture GHCR image (`linux/amd64` + `linux/arm64`) — no Rust or Node build toolchain needed on your server. Hardened by default with `read_only: true`, `no-new-privileges:true`, `cap_drop: ALL`, and non-root `webdesk (1000:1000)` execution.

> **Important Deployment Notes**:
> 1. **Bind Loopback Behind Reverse Proxies**: When running behind Nginx / Caddy / Traefik on the same host, set `BIND_HOST=127.0.0.1` (`init-env.mjs --bind-loopback`) so clients cannot bypass your proxy to reach port `3000` directly.
> 2. **Local / LAN Pure HTTP Testing**: Compose defaults to `COOKIE_SECURE=true` for HTTPS deployments. When testing locally over plain `http://localhost:3000`, set `COOKIE_SECURE=false` (`init-env.mjs --http-local`) or browsers will refuse to store/send the login cookie.
> 3. **SQLite WAL Requires Local Disk**: `./data` must reside on a local filesystem (ext4 / xfs / APFS / NTFS) — **never mount it on NFS / SMB / CIFS**.

### Step 1: Generate `.env` with Cryptographically Strong Secrets

```bash
# Recommended: cross-platform zero-dependency initializer (Node.js >= 22)
node scripts/init-env.mjs

# Common presets:
# - Behind a same-host reverse proxy (sets BIND_HOST=127.0.0.1 and production CORS_ORIGINS):
node scripts/init-env.mjs --bind-loopback --origin=https://desk.example.com
# - Local / LAN pure HTTP testing on a custom port (sets COOKIE_SECURE=false & syncs PORT / CORS_ORIGINS):
node scripts/init-env.mjs --http-local --port=8080
```

Without Node.js on the host, copy `.env.example` to `.env` and populate `JWT_SECRET` and `AI_ENCRYPTION_KEY` with two distinct `openssl rand -hex 32` values.

### Step 2: Pull & Start

```bash
docker compose up -d
```

Verify health:

```bash
docker compose ps
curl -fsS http://127.0.0.1:3000/api/v1/health
```

### Optional: Build Locally from Source

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

### Optional: Strictly Rootless Target (Kubernetes / Zero Capabilities)

`Dockerfile` keeps the `runtime` stage (`setpriv` privilege drop) as the final default stage so plain `docker build .` works seamlessly with default host volumes, while providing a named `runtime-rootless` stage (`USER 1000:1000`) and publishing matching `-rootless` multi-arch tags to GHCR (e.g. `ghcr.io/woodnaonly/webdesk:latest-rootless`). `docker-entrypoint.sh` automatically runs `test -r -w -x` preflight checks with clear remediation guidance when started as non-root:

```bash
mkdir -p ./data/uploads ./data/.uploads_tmp
chown -R 1000:1000 ./data
# Pull prebuilt GHCR rootless image via WEBDESK_IMAGE=ghcr.io/woodnaonly/webdesk:latest-rootless
# Or build locally from source:
DOCKER_TARGET=runtime-rootless docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

---

## Production Environment Variables

| Variable | Default (Compose) | Required | Description |
| --- | --- | --- | --- |
| `WEBDESK_IMAGE` | `ghcr.io/woodnaonly/webdesk:latest` | No | Container image ref (pin a version tag like `:1.0.0` in production) |
| `BIND_HOST` | `0.0.0.0` | No | Host bind address; set to `127.0.0.1` behind a same-host reverse proxy |
| `PORT` | `3000` | No | Published host port (container listens on `3000`) |
| `MEM_LIMIT` | `512m` | No | Container memory limit |
| `WEBDESK_ENV` | `production` | Rec. | Enables strict production secret enforcement and blocks `DEV_MODE=true` |
| `JWT_SECRET` | *(empty)* | **Yes** | HS256 JWT signing secret (>= 32 bytes, distinct from `AI_ENCRYPTION_KEY`; also supports `JWT_SECRET_FILE`) |
| `JWT_SECRET_FILE` / `JWT_SECRET_PREVIOUS` | *(empty)* | No | Docker Secrets file path (`*_FILE`) and previous key (`*_PREVIOUS` / `*_PREVIOUS_FILE`) for zero-downtime key rotation |
| `AI_ENCRYPTION_KEY` | *(empty)* | **Yes** | AES-256-GCM master key for cloud AI API keys (>= 32 bytes, distinct from `JWT_SECRET`; also supports `AI_ENCRYPTION_KEY_FILE`) |
| `AI_ENCRYPTION_KEY_FILE` / `AI_ENCRYPTION_KEY_PREVIOUS` | *(empty)* | No | Docker Secrets file path and previous key (old/v1 ciphertext transparently upgrades on next access) |
| `JWT_EXPIRES_DAYS` | `7` | No | JWT session lifetime in days (`1..=365`) |
| `COOKIE_SECURE` | `true` | Rec. | Keep `true` under HTTPS; set `false` for plain HTTP local testing |
| `CORS_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Rec. | Allowed Web origins for CORS & Cookie CSRF (wildcard `*` forbidden; strict same-origin is allowed automatically) |
| `ALLOWED_EXTENSION_IDS` | `gcjapfhfjkajhphodmbapdfgafoodajg` | No | Comma-separated allowed browser extension IDs |
| `ALLOW_REGISTRATION` | `true` | No | Toggle public sign-ups; set `false` after creating your personal account |
| `MAX_USERS` | *(unlimited)* | No | Optional hard cap on total registered users (e.g. `1` for single-user hosting) |
| `TRUST_PROXY_HEADERS` | `false` | No | Parse `X-Forwarded-For` / `X-Real-IP` only when direct TCP peer matches `TRUSTED_PROXIES` |
| `TRUSTED_PROXIES` | `127.0.0.1/32,::1/128` | No | Trusted reverse proxy IPs/CIDRs (add `172.16.0.0/12` for Docker Bridge proxies) |
| `MAX_UPLOAD_QUOTA_MB` | `100` | No | Per-user cumulative upload quota in MB (10MB single file cap, 256KB SVG cap) |
| `UPLOAD_RATE_LIMIT_PER_MIN` | `20` | No | Sliding-window upload requests per minute |
| `ARGON2_MAX_CONCURRENCY` | `6` | No | Max concurrent Argon2id hash/verify tasks (`1..=64`) |
| `AI_REQUIRE_AUTH_FOR_PROXY` | `true` | Rec. | Require authentication for `POST /api/v1/ai/chat` |
| `AI_CHAT_RATE_LIMIT_PER_MIN` | `30` | No | AI chat requests per minute (per-user when signed in, per-IP when anonymous) |
| `AI_MAX_CONCURRENT_STREAMS` | `32` | No | Global concurrent AI proxy requests (streaming & non-streaming) |
| `DIRECTORY_PROXY_RATE_LIMIT_PER_MIN` | `60` | No | Per-IP icon fetch & embed-check requests per minute |
| `DAILY_HOT_API_URL` | *(empty)* | No | Optional external `DailyHotApi` endpoint (allows Docker/private containers like `http://dailyhot:6688`, still blocks cloud metadata IPs; falls back to native Rust fetchers) |
| `AI_ALLOW_LOCAL_BASE_URL` | `false` | No | Allow AI proxy `http://` access to loopback / allowlisted LAN hosts (public hosts require `https://`; keep `false` on public servers) |
| `AI_ALLOWED_LOCAL_PORTS` | `11434,1234` | No | Allowed local ports when `AI_ALLOW_LOCAL_BASE_URL=true` (Ollama / LM Studio) |
| `AI_ALLOWED_LOCAL_HOSTS` | *(loopback only)* | No | Additional LAN/container hostnames or IPs allowed when `AI_ALLOW_LOCAL_BASE_URL=true` (e.g. `host.docker.internal,192.168.1.50`) |
| `DATABASE_URL` | `sqlite:/app/data/webdesk.db?mode=rwc` | No | SQLite DSN (entrypoint dynamically derives data dir & DB prefix ownership) |
| `UPLOAD_DIR` | `/app/data/uploads` | No | Upload directory (entrypoint also manages sibling `.<basename>_tmp` staging dir) |
| `RUST_LOG` | `info` | No | Structured log filter (`trace \| debug \| info \| warn \| error`) |
| `LOG_FORMAT` | `text` | No | Log format: `text` (default) or `json` (single-line structured JSON) |
| `METRICS_TOKEN` | *(disabled)* | No | Optional token enabling Prometheus `/metrics` & `/api/v1/metrics` (`404` when unset) |

### Built-in Rust Ops CLI & Docker Secrets

You can run zero-dependency operational commands directly with the `webdesk-backend` binary inside the container (no host Node.js or `sqlite3` required):

```bash
# 1. Online consistent SQLite snapshot (VACUUM INTO; refuses to overwrite existing files)
docker compose exec -u 1000:1000 webdesk /app/webdesk-backend --backup /app/data/webdesk-backup.db

# 2. Reset a user's password (Argon2id + increments token_version to revoke all active tokens)
docker compose exec -u 1000:1000 -e WEBDESK_NEW_PASSWORD='NewStrongPassword!' webdesk \
  /app/webdesk-backend --reset-password alice

# 3. Generate a .env file with high-entropy secrets (equivalent to node scripts/init-env.mjs)
docker run --rm -v "$PWD:/out" ghcr.io/woodnaonly/webdesk:latest --init-env /out/.env

# 4. Run the built-in healthcheck probe (exits 0 only on HTTP 200)
docker compose exec -u 1000:1000 webdesk /app/webdesk-backend --healthcheck
```

> **Docker Secrets & Key Rotation**: Set `JWT_SECRET_FILE` / `AI_ENCRYPTION_KEY_FILE` to read secrets from mounted files (e.g. `/run/secrets/jwt_secret`). To rotate keys without downtime, move the retiring keys to `JWT_SECRET_PREVIOUS` / `AI_ENCRYPTION_KEY_PREVIOUS` (or their `*_FILE` variants), set the new keys, and restart.

---

## Reverse Proxy Examples

All reverse proxy configs should **disable buffering on `/api/v1/ai/chat`** for real-time SSE streaming, **allow 12MB uploads on `/api/v1/upload`**, and **forward real client IPs** (with `.env` configured to `BIND_HOST=127.0.0.1`, `TRUST_PROXY_HEADERS=true`, `TRUSTED_PROXIES=127.0.0.1/32,::1/128,172.16.0.0/12`, and `CORS_ORIGINS=https://desk.example.com`).

### 1. Nginx

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name desk.example.com;

    # ssl_certificate / ssl_certificate_key ...
    client_max_body_size 2m;

    location = /api/v1/ai/chat {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding on;
        proxy_read_timeout 600s;
    }

    location = /api/v1/upload {
        client_max_body_size 12m;
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### 2. Caddy (Automatic HTTPS + Unbuffered SSE)

```caddyfile
desk.example.com {
    # Exclude AI SSE stream from response compression to prevent chunk buffering
    @not_ai not path /api/v1/ai/chat
    encode @not_ai zstd gzip

    handle /api/v1/ai/chat {
        request_body {
            max_size 2MB
        }
        reverse_proxy 127.0.0.1:3000 {
            flush_interval -1
            header_up X-Real-IP {remote_host}
            transport http {
                response_header_timeout 600s
                read_timeout 600s
            }
        }
    }

    handle /api/v1/upload {
        request_body {
            max_size 12MB
        }
        reverse_proxy 127.0.0.1:3000 {
            header_up X-Real-IP {remote_host}
        }
    }

    handle {
        request_body {
            max_size 2MB
        }
        reverse_proxy 127.0.0.1:3000 {
            header_up X-Real-IP {remote_host}
        }
    }
}
```

### 3. Traefik v3 (Docker Labels)

Append the following labels and proxy network in `docker-compose.override.yml`. **Make sure to set `TRUST_PROXY_HEADERS=true` and add your `traefik-public` Docker network CIDR to `TRUSTED_PROXIES`** in `.env` (for example `TRUSTED_PROXIES=127.0.0.1/32,::1/128,172.16.0.0/12`) so WebDesk trusts forwarded client IPs from Traefik:

```yaml
services:
  webdesk:
    networks:
      - traefik-public
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.webdesk.rule=Host(`desk.example.com`)"
      - "traefik.http.routers.webdesk.entrypoints=websecure"
      - "traefik.http.routers.webdesk.tls.certresolver=letsencrypt"
      - "traefik.http.services.webdesk.loadbalancer.server.port=3000"
      - "traefik.http.services.webdesk.loadbalancer.responseforwarding.flushinterval=-1"
      - "traefik.http.middlewares.webdesk-buffering.buffering.maxRequestBodyBytes=12582912"
      - "traefik.http.routers.webdesk.middlewares=webdesk-buffering"

networks:
  traefik-public:
    external: true
```

---

## Upgrade & Rollback Guide

### Upgrading

```bash
# 1. Take a consistent online backup before upgrading
node scripts/backup-sqlite.mjs --db=./data/webdesk.db --out-dir=./backups

# 2. Pull the new image tag and recreate the container
docker compose pull
docker compose up -d

# 3. Verify health
curl -fsS http://127.0.0.1:3000/api/v1/health
```

### Rolling Back

```bash
# 1. Stop the container first so SQLite WAL is quiescent
docker compose stop webdesk

# 2. Verify and atomically restore DB + uploads (blocks active WAL writes & removes post-backup dirty files)
node scripts/restore-sqlite.mjs \
  --archive=./backups/webdesk-full-YYYYMMDD-HHMMSS.tar.gz \
  --target-dir=./data \
  --apply --force

# 3. Pin WEBDESK_IMAGE in .env back to the previous tag and start
docker compose up -d
```

---

## SQLite WAL Online Hot Backup & Cron Templates

Because WebDesk runs SQLite in **WAL** mode, **never raw-copy `data/webdesk.db` while the container is running**. Use the built-in zero-dependency hot backup utility (requires host Node.js >= 22; uses UTC filenames, `0644` TAR permissions, and `stream/promises` `pipeline`):

```bash
# Create an online hot backup and prune archives older than 14 days
node scripts/backup-sqlite.mjs --db=./data/webdesk.db --out-dir=./backups --keep-days=14

# Read-only integrity verification (backup-meta.json + PRAGMA integrity_check)
node scripts/restore-sqlite.mjs --archive=./backups/webdesk-full-YYYYMMDD-HHMMSS.tar.gz
```

### Linux / macOS Crontab

> **Permissions Note**: The container runs as UID `1000` (`webdesk`), which owns `./data/webdesk.db` and its `-wal`/`-shm` sidecars. Run the backup cron under **UID `1000`** whenever possible so file ownership stays aligned and SQLite does not create root-owned sidecars; if you must run as `root`, verify `./data` permissions or invoke the container's built-in `--backup` CLI instead.

```cron
# Daily at 03:15 — hot backup with 14-day retention
15 3 * * * cd /opt/webdesk && /usr/bin/node scripts/backup-sqlite.mjs --db=./data/webdesk.db --out-dir=./backups --keep-days=14 >> /var/log/webdesk-backup.log 2>&1
```

### Windows Task Scheduler (PowerShell)

```powershell
$action = New-ScheduledTaskAction -Execute "node.exe" `
  -Argument "scripts/backup-sqlite.mjs --db=./data/webdesk.db --out-dir=./backups --keep-days=14" `
  -WorkingDirectory "C:\srv\webdesk"
$trigger = New-ScheduledTaskTrigger -Daily -At 3:15AM
Register-ScheduledTask -TaskName "WebDesk-SQLite-Backup" -Action $action -Trigger $trigger -Description "Daily WebDesk SQLite WAL online backup"
```

---

## Cross-Platform Local Development (Windows / macOS / Linux)

### Prerequisites

- **Node.js** `>= 22.0.0`
- **pnpm** `>= 10.0.0` (pinned to `pnpm@10.32.1` via `packageManager`; enable Corepack with `corepack enable`)
- **Rust** matching [rust-toolchain.toml](rust-toolchain.toml) (with `rustfmt` and `clippy`)

### Running Locally

```bash
# 1. Install workspace dependencies
pnpm install --frozen-lockfile

# 2. Create backend/.env for local development (uses isolated backend/data/webdesk.db)
cp backend/.env.example backend/.env
# Windows PowerShell: Copy-Item backend\.env.example backend\.env -ErrorAction SilentlyContinue

# 3. Start Rust backend (cwd=backend/) and Vite frontend in parallel
pnpm dev

# Optionally watch-build the Chrome MV3 extension alongside them:
pnpm dev -- --with-extension
```

On Windows, `scripts/dev-all.mjs` and `scripts/run-cargo.mjs` automatically detect `%USERPROFILE%\.cargo\bin` and inject it into child `PATH` without Node 22 `DEP0190` warnings; on POSIX, `dev-all.mjs` spawns detached process groups and guarantees clean teardown with a 5-second `SIGKILL` fallback.

### Common Workspace Commands

| Command | Purpose |
| --- | --- |
| `pnpm init:env` | Generate `.env` with high-entropy `JWT_SECRET` & `AI_ENCRYPTION_KEY` |
| `pnpm dev` / `pnpm dev:backend` / `pnpm dev:frontend` / `pnpm dev:extension` | Start full-stack or single-service dev servers |
| `pnpm check:presets` / `pnpm sync:presets` | Verify or regenerate frontend boot presets from `docs/presets.json` |
| `pnpm check:constants` | Verify cross-language constant parity between `packages/shared/src/` and `backend/src/` |
| `pnpm lint:web` | Check UTF-8 no-BOM, `.sh` LF-only, pnpm `catalog:`, 6-way Rust version parity (and forbid duplicate `backend/rust-toolchain.toml`), and static safety rules |
| `pnpm lint:biome` / `pnpm format:check` | Run Biome lint gate and formatting check |
| `pnpm lint:backend` / `pnpm fmt:backend` | Run `cargo clippy --locked --all-targets -- -D warnings` and `cargo fmt --check` |
| `pnpm typecheck` / `pnpm test` / `pnpm build` | Full monorepo typecheck, unit/integration tests (`--locked`), and builds |
| `pnpm pack:extension` | Build, audit MV3 manifest/CSP/dist, and produce a deterministic extension ZIP |
| `pnpm check` | **Full quality gate**: presets, constants, rustfmt, lint, typecheck, tests, build, and extension audit |

---

## Loading the Chrome / Edge Extension

```bash
pnpm pack:extension
```

The unpacked extension bundle is emitted to `extension/dist/`, and the deterministic Chrome Web Store ZIP archive is emitted to `extension/release/webdesk-extension-v<version>.zip`. Open `chrome://extensions/` or `edge://extensions/`, enable **Developer mode**, click **Load unpacked**, and select `extension/dist/`.

---

## Documentation & Governance

- Authoritative API Contract & 11-Table SQLite DDL: [docs/api-contract.md](docs/api-contract.md)
- Design System, Context Menu & Presets Spec: [docs/design-and-presets.md](docs/design-and-presets.md)
- Chrome Web Store Bilingual Privacy Policy: [docs/privacy-policy.html](docs/privacy-policy.html)
- Browser Extension Guide: [extension/README.md](extension/README.md)
- Security Policy & Self-Hosting Checklist: [SECURITY.md](SECURITY.md)
- Contributing Guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- License: [MIT License](LICENSE)
