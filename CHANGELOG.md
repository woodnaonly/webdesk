# Changelog

All notable changes to **WebDesk Cloud Desktop** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Removed
- **AI Features**: Completely removed the built-in AI assistant widget, AI chat modal/proxy (`/api/v1/ai/*`), `ai_user_settings` / `user_ai_configs` table (via `0005_drop_ai_configs` migration), and all `AI_*` environment variables (`AI_ENCRYPTION_KEY*`, `AI_REQUIRE_AUTH_FOR_PROXY`, `AI_CHAT_RATE_LIMIT_PER_MIN`, `AI_MAX_CONCURRENT_STREAMS`, `AI_ALLOW_LOCAL_*`).

### Security
- **Backend**: Hardened SVG sanitizer against nested `<style>` bypasses and unescaped `<` inside attribute values; fixed `strict_env` check to include `TRUST_PROXY_HEADERS`; enforced Fail-Closed raster dimension validation with >64KB JPEG EXIF seeking; added `SHARE_REQUIRE_AUTH` and global share byte watermark; enforced `METRICS_TOKEN >= 32 bytes` in strict mode with auth-failure rate limiting; prevented weather coordinate cache poisoning; eliminated Argon2id auth rate-limit TOCTOU races and added write rate limiters across remaining mutating endpoints; redacted secrets in `AppConfig::Debug`; added Docker Secrets (`JWT_SECRET_FILE`) and key rotation (`JWT_SECRET_PREVIOUS`); enabled strict same-origin Cookie CSRF verification; added baseline `Content-Security-Policy` and `Permissions-Policy` headers; sanitized shared `custom_font_url` and fail-closed unclosed CSS comments.
- **Frontend & Shared**: Tightened package font CDN allowlist; blocked external WebFont loading inside `?preview=` / `?share=` sandboxes; narrowed relative asset paths to `/uploads/` only; added prototype pollution guards; replaced raw auth token in GET request deduplication keys with monotonic `sessionEpoch`; added Netscape HTML bookmark import size caps and base64 favicon downgrade.
- **Extension**: Hardened preload session-storage transient error resilience, Service Worker context-menu self-healing (including Firefox duplicate-id error matching), real `permissions.contains`/`request` checks for default official origin, endpoint-switch privacy cache cleanup, tightened MV3 CSP, and Firefox MV3 (`>= 128.0`) manifest & dist audits.
- **CI/CD & Docker**: Fixed `.dockerignore` / `Dockerfile` `.env.example` embedding with automated `include_str!` static checks in `lint-check.mjs`; hardened `docker-entrypoint.sh` (exact SQLite sidecar list, rootless `--healthcheck` privilege drop, `sqlite:file:` stripping, `find` exit-code capture) and added ShellCheck linting in CI/Release; enforced blocking `rustsec` and `pnpm audit --prod --audit-level=high` gates; added frontend & extension Vitest DOM tests to CI (Linux & Windows) and Release gates; added Firefox MV3 build/audit to Release workflow; replaced unpinned `dtolnay/rust-toolchain@master` with `rust-toolchain.toml` verification.

### Added
- **Backend Ops & Observability**: Zero-dependency Rust CLI flags (`--reset-password`, `--backup`, `--init-env`, `--version`), `LOG_FORMAT=json` structured logging, optional token-gated Prometheus metrics endpoint (`METRICS_TOKEN`), `SHARE_REQUIRE_AUTH` toggle, and degraded HTTP `503` reporting on `GET /api/v1/health`.
- **Frontend**: Warm-amber `sunset` theme, `?share=<code>` direct share preview URL support, PWA `manifest.webmanifest`, automatic build-time SW cache version injection + LRU eviction, DockBar Portal Tooltip, and improved accessibility (`aria-label`, modal stack layering, `htmlFor` bindings).
- **Extension**: Authorized permissions management UI in Options, Firefox MV3 (`>= 128.0`) build & audit (`pnpm build:firefox` / `pnpm audit:firefox`), Vitest DOM tests, and PNG IHDR validation in icon generator.
- **Scripts & Governance**: Unified 6-file workspace version bumper (`scripts/bump-version.mjs`), cross-platform `scripts/run-cargo.mjs` launcher (reused in `dev-all.mjs` with gentle-then-force Windows shutdown), PowerShell-compatible WAL cleanup hints in `scripts/restore-sqlite.mjs`, `--port` / `--origin` flags and post-init deployment notices in `scripts/init-env.mjs`, transactional DB rollback & live lock detection in `scripts/restore-sqlite.mjs`, `ENOSPC` backpressure deadlock fix & collision-safe naming in `scripts/backup-sqlite.mjs`, GitHub issue/PR templates, and `CHANGELOG.md`.

## [1.0.0] - 2026-12-08

### Added
- Initial full-stack release of WebDesk Cloud Desktop:
  - Rust backend (Axum 0.8 + Tokio + SQLx 0.8 + SQLite WAL dual-pool, 11 core tables).
  - React 19 + Vite 6 + Tailwind CSS v4 frosted-glass Web SPA with 10 built-in widgets and 17-category / 161-site directory.
  - Chrome / Edge Manifest V3 extension (New Tab, Popup quick bookmarking, Context Menus, Options, optional `bookmarks`/`management`/host permissions).
  - Multi-arch GHCR Docker images (`linux/amd64`, `linux/arm64`) with `read_only`, `cap_drop: ALL`, and `runtime-rootless` target.
  - Cross-platform zero-dependency Node.js 22 operational scripts (`init-env.mjs`, `dev-all.mjs`, `backup-sqlite.mjs`, `restore-sqlite.mjs`, `lint-check.mjs`, `check-shared-constants.mjs`).

[Unreleased]: https://github.com/woodnaonly/webdesk/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/woodnaonly/webdesk/releases/tag/v1.0.0
