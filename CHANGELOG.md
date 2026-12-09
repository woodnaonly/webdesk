# Changelog

All notable changes to **WebDesk Cloud Desktop** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- **Backend**: Hardened SVG sanitizer against nested `<style>` bypasses and unescaped `<` inside attribute values; enforced `https://` for public AI proxy endpoints (`AI_ALLOWED_LOCAL_HOSTS` allowlist for local HTTP); prevented weather coordinate cache poisoning; eliminated Argon2id auth rate-limit TOCTOU races and added write rate limiters across remaining mutating endpoints; redacted secrets in `AppConfig::Debug`; added Docker Secrets (`JWT_SECRET_FILE` / `AI_ENCRYPTION_KEY_FILE`) and key rotation (`JWT_SECRET_PREVIOUS` / `AI_ENCRYPTION_KEY_PREVIOUS`); enabled strict same-origin Cookie CSRF verification; added baseline `Content-Security-Policy` and `Permissions-Policy` headers; sanitized shared `custom_font_url` and fail-closed unclosed CSS comments.
- **Frontend & Shared**: Tightened package font CDN allowlist; blocked external WebFont loading inside `?preview=` / `?share=` sandboxes; narrowed relative asset paths to `/uploads/` only; added prototype pollution guards; replaced raw auth token in GET request deduplication keys with monotonic `sessionEpoch`.
- **Extension**: Hardened `preload.js` session-storage transient error resilience, Service Worker context-menu self-healing, temporary host permission revocation after connection testing, and MV3 dist/SW static audits.
- **CI/CD & Docker**: Replaced unpinned `dtolnay/rust-toolchain@master` with `rust-toolchain.toml` verification; enforced `pnpm format:check` and scheduled blocking security audits; added release container smoke tests, BuildKit provenance & SBOM attestations, and `-rootless` multi-arch image publication; reordered `Dockerfile` so `runtime` is the default build target.

### Added
- **Backend Ops & Observability**: Zero-dependency Rust CLI flags (`--reset-password`, `--backup`, `--init-env`), `LOG_FORMAT=json` structured logging, optional token-gated Prometheus metrics endpoint (`METRICS_TOKEN`), and degraded HTTP `503` reporting on `GET /api/v1/health`.
- **Frontend**: Warm-amber `sunset` theme, `?share=<code>` direct share preview URL support, PWA `manifest.webmanifest`, and improved accessibility (`aria-label`, modal stack layering, `htmlFor` bindings).
- **Extension**: Authorized permissions management UI in Options, Firefox MV3 manifest build helper (`extension/scripts/build-firefox.mjs`), and PNG IHDR validation in icon generator.
- **Scripts & Governance**: Cross-platform `scripts/run-cargo.mjs` launcher, `--port` / `--origin` flags in `scripts/init-env.mjs`, transactional DB rollback & live lock detection in `scripts/restore-sqlite.mjs`, `ENOSPC` backpressure deadlock fix & collision-safe naming in `scripts/backup-sqlite.mjs`, GitHub issue/PR templates, and `CHANGELOG.md`.

## [1.0.0] - 2026-12-08

### Added
- Initial full-stack release of WebDesk Cloud Desktop:
  - Rust backend (Axum 0.8 + Tokio + SQLx 0.8 + SQLite WAL dual-pool, 11 core tables).
  - React 19 + Vite 6 + Tailwind CSS v4 frosted-glass Web SPA with 10 built-in widgets and 17-category / 161-site directory.
  - Chrome / Edge Manifest V3 extension (New Tab, Popup quick bookmarking, Context Menus, Options, optional `bookmarks`/`management`/host permissions).
  - Multi-arch GHCR Docker images (`linux/amd64`, `linux/arm64`) with `read_only`, `cap_drop: ALL`, and `runtime-rootless` target.
  - Cross-platform zero-dependency Node.js 22 operational scripts (`init-env.mjs`, `dev-all.mjs`, `backup-sqlite.mjs`, `restore-sqlite.mjs`, `lint-check.mjs`, `check-shared-constants.mjs`).
