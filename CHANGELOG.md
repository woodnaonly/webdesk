# Changelog

All notable changes to **WebDesk Cloud Desktop** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.1.0] - 2026-12-09

### Added
- **OmniSearch Command Palette, Calculator, Bangs & Translate Dictionary**:
  - Added `>` / `》` command palette (`omniCommands.ts`) for instant theme/layout/edit/undo toggling, modal/tool launching, page jumping, and quick-adding todos (`>todo ...`) or notes (`>note ...`).
  - Added zero-`eval` recursive-descent math evaluator & unit converter (`safeMathEval.ts`) with one-click clipboard copy, plus customizable Bang search prefixes (`g `, `b `, `bi `, `gh `, `zh ` + custom `engine.bang`) and drag/inline-edit management in `SearchEngineModal`.
  - Enabled direct local Todo check-off and direct Note editor jump (`webdesk:open-note`) from OmniSearch hits; upgraded `QuickTranslatePanel` & `QuickTranslateWidget` with source-language selection, debounced auto-translate, browser TTS, Google dictionary `phonetic`/`definitions`, and fixed Youdao external query URL.
- **Global Undo Stack (`Ctrl/Cmd+Z`), Batch Desktop Organization & Modals Polish**:
  - Added a 10-step global `undoSlice` covering page deletion, icon removal, folder dissolve, Dock removal, todo/note deletion, and batch deletion with interactive Undo toasts and `Ctrl/Cmd+Z` shortcut.
  - Added edit-mode multi-select batch toolbar (move page, group into folder, batch delete, sort by name/type), `PageDots` drag-to-reorder pages, tile **Copy URL** / **Duplicate** context actions, full Dock item editing in `EditItemModal`, `FolderModal` search & sort (`>= 6` items), `AddIconModal` target destination picker + `themeColor`/`description` auto-fill, `SettingsModal` live search, `WallpaperModal` local IndexedDB delete / 3-stop angled gradient / favorites slideshow rotation, `IframeModal` address bar, and responsive `GuideModal`.
- **Productivity Widgets Depth & Built-in Tools**:
  - Unlocked `countdown` anniversary/count-up mode + holiday presets, `hotlist` `openInIframe` toggle, and inline `TodoItem` editing (`text`, `priority`, `dueDate`) with "Clear completed" and cross-size filter tabs.
  - Connected `CalendarTodoPopover` directly to `TodoItem.dueDate` with day dot indicators, date filtering, and date-bound quick creation.
  - Upgraded `PomodoroWidget` with unfinished-todo binding, skip-phase button, `autoStartNext`, `2x2` long-break config, and background `Notification` API alerts; added pure-React `SafeMarkdownPreview` (with interactive `- [ ]` checklists) and sidebar search to `NotesWidget`.
  - Extended `GET /api/v1/widgets/weather` with Open-Meteo 24h `hourly` trend, precipitation probability, `uvIndex`, and parallel best-effort `aqi`/`aqiLabel`; added SSRF-guarded `GET /api/v1/widgets/rss` (RSS 2.0 & Atom) with keyword filtering and one-click desktop bookmarking in `HotListPopover`; expanded `WorldClockPopover` (33 searchable IANA timezones + offset badges) and `QuotesWidget` category switcher; added JSON key-sort/search/session persistence and QR Wi-Fi/vCard/center-badge builders.
- **Browser Extension Power Workflows**:
  - Added on-demand optional `"tabs"` permission (`optional_permissions` only; resident `permissions` remains strictly `["storage", "contextMenus", "activeTab"]`) powering the Popup **OneTab** batch window-tab saver (`folder_batch`).
  - Upgraded Extension Popup with `/api/v1/directory/fetch-icon` auto-fetch (`title`, `icon`, `themeColor`, `description`), offline already-bookmarked duplicate detection (`ExtensionMetadata.existingUrls`), and last-used Page/Folder target memory.
  - Extended Service Worker context menus with Page -> Folder submenus and `selection` clipping ("剪藏选中文字到 WebDesk 便签 / 待办"); added Cloud-synced **Scenario Profiles** in `ExtensionManagerModal` and interactive folder/item checkbox tree + URL deduplication in `BookmarksModal`.
- **Passive Multi-Device Sync, Snapshot Diffs & Non-Destructive Sharing**:
  - Added `GET /api/v1/config/version` for throttled silent multi-device pull on tab visibility when clean, daily `source: "auto"` backup snapshots, `GET /api/v1/backups/{id}` snapshot inspection, and structured `configDiff.ts` summaries in `ConfigMergeModal` & `CloudAndLocalBackupSection`.
  - Added additive migration `0010_share_metadata.sql` (`owner_user_id`, `title`, `scope`), `GET /api/v1/share/mine`, `DELETE /api/v1/share/{code}` owner revocation, and 3 non-destructive apply modes (`replace` / `newPage` / `themeOnly`) for share codes, presets, and JSON imports.

### Fixed
- **Extension Manager Icons CSP**: Added least-privilege `chrome://extension-icon chrome-extension:` (Chrome) and `moz-extension:` (Firefox) to MV3 `img-src` plus resilient `ExtensionItemCard` `onError` fallback.
- **Frosted Glass & Search Popover Legibility**: Fixed `backdrop-filter` / `-webkit-backdrop-filter` declaration order so Tailwind v4 / LightningCSS preserves standard `backdrop-filter` across all 8 `.glass-*` classes in Chrome/Edge/Firefox; upgraded search bar and all 4 popovers with high-opacity frosted surfaces, Light/Dark/Sunset tokens, and soft `data-search-popover` desktop grid dimming.
- **Search Suggestions UTF-8 Encoding**: Added `&ie=utf-8` to Baidu OpenSearch suggest (fixing GBK mojibake), `&ie=utf-8&oe=utf-8` to Google suggest, migrated Bing from HTTP 204 `osjson.aspx` to UTF-8 JSON `qsonhs.aspx`, and enforced strict UTF-8 decoding with `\u{FFFD}` filtering.

## [2.0.0] - 2026-12-09

### Removed
- **AI Features (Breaking)**: Completely removed the built-in AI assistant widget, AI chat modal/proxy (`/api/v1/ai/*`), `ai_user_settings` / `user_ai_configs` table (via `0005_drop_ai_configs` migration), and all `AI_*` environment variables (`AI_ENCRYPTION_KEY*`, `AI_REQUIRE_AUTH_FOR_PROXY`, `AI_CHAT_RATE_LIMIT_PER_MIN`, `AI_MAX_CONCURRENT_STREAMS`, `AI_ALLOW_LOCAL_*`).

### Added
- **Multi-Device Session Management**:
  - Added `0007_user_sessions.sql` (`user_sessions` table) and optional JWT `sid` claim (backward-compatible with legacy tokens without `sid`); single-device logout revokes only the active session while password change, account deletion, and `--reset-password` revoke all sessions and increment `token_version`.
  - Added `GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/{id}` (IDOR-checked), and `POST /api/v1/auth/sessions/revoke-others`, plus a built-in **Logged-in Devices** UI panel in the account modal for inspecting active sessions and remotely revoking other devices.
- **Bilingual Internationalization (i18n — `zh-CN` / `en-US`)**:
  - Added a lightweight bilingual i18n layer across the React SPA (`frontend/src/i18n/`), Chrome/Firefox extension Popup/Options (`extension/src/shared/i18n.ts`), and extension manifest `_locales/{zh_CN,en}/messages.json` with runtime language switching and browser-language auto-detection.
  - Added stable `errorCode` (`API_ERROR_REASON_CODES`) to backend error envelopes while preserving existing Chinese `message` text for full backward compatibility.
- **Shared Package & Monorepo Architecture**:
  - Added `packages/shared/constants.json` as the cross-language single source of truth checked by `@webdesk/shared`, `backend/tests/contract_parity.rs`, and `scripts/check-shared-constants.mjs`.
  - Split `@webdesk/shared` subpath exports (`./types`, `./direct-url`, `./server-probe`, `./chrome`, `./contracts`, `./constants.json`), enabled `"sideEffects": false`, and enforced zero reverse imports from extension Popup/Options/Background into `frontend/src`.
- **Distroless Rootless Image & Self-Hosting Templates**:
  - Switched `Dockerfile` `runtime-rootless` target to `gcr.io/distroless/cc-debian12:nonroot` (`USER 1000:1000`, minimal `/etc/passwd` & `/etc/group` + `HOME=/app`, direct `/app/webdesk-backend` entrypoint & `--healthcheck`) with built-in Rust storage permission preflight diagnostics (`ops::preflight_storage_permissions`), and added `docker-compose.rootless.yml` (`cap_add: !reset []`) for true zero-capability Docker Compose deployment.
  - Added `docs/deploy/kubernetes-rootless.yaml` (fail-fast `<REPLACE_ME>` secret placeholders, pinned `:2.0.0-rootless` tag, zero-I/O `/api/v1/livez` liveness probe, tightened `TRUSTED_PROXIES`, and minimal `NetworkPolicy`), split validatable Prometheus templates (`docs/deploy/prometheus/prometheus.yml` & `docs/deploy/prometheus/alerts.yml`), plus `webdesk_logs_dropped_total` Prometheus metric and `METRICS_TOKEN_FILE` Docker Secret support.
- **Firefox MV3 Release Packaging & AMO Privacy Policy**:
  - Added `gecko.data_collection_permissions` (`required: ["none"]`, `optional: ["authenticationInfo", "bookmarksInfo"]`), bilingual `extension/PRIVACY.md`, `pnpm zip:firefox` / `pnpm pack:firefox`, and automated Firefox MV3 ZIP publishing + `SHA256SUMS.txt` in `.github/workflows/release.yml`.
- **Backend Ops, Frontend & Tooling**:
  - Zero-dependency Rust CLI flags (`--reset-password`, `--backup`, `--init-env` with full `--http-local`/`--bind-loopback`/`--port`/`--origin`/`--fill-missing` support, `--version`), `LOG_FORMAT=json` structured logging with explicit exit flush, optional token-gated `/metrics`, `SHARE_REQUIRE_AUTH`, `DIRECTORY_PROXY_REQUIRE_AUTH`, and degraded HTTP `503` health reporting (`dbWritable` / `uploadDirWritable`).
  - Warm-amber `sunset` theme, `?share=<code>` preview URL support, PWA `manifest.webmanifest`, non-blocking `ConfirmDialogModal`, DockBar Portal Tooltip, and `.node-version` (`22.16.0`).

### Security
- **Extension Session Privacy & Cold-Start Isolation**: Fixed storage key prefix mismatch in `SESSION_PRIVACY_PREFIXES` (`webdesk_guest_config_v1:`, `webdesk_config_meta_v1:`, `webdesk_user_config_v1:`, `webdesk_cloud_dirty:`) plus `webdesk_wp_tiny_poster` and IndexedDB `webdesk_assets_v1` cleanup in session-only mode and emergency recovery; eliminated New Tab cold-start `localStorage` race via deferred store initialization (`__WEBDESK_DEFER_STORE_INIT__` + `rehydrateDesktopStoreFromStorage()`).
- **MV3 CSP & Remote Code Audit**: Tightened extension CSP `style-src` to the 9 vetted font CDN origins and `frame-src` to `https:` (blocking `http:` iframes in extension mode); stripped dynamic `import()` fallback from production builds and added `dist/assets/*.js` static remote-code scanning in `verify-manifest.mjs`.
- **Backend Hardening**:
  - Hardened `wallpaper_favorites` against OOM/quota abuse (`MAX_URL_LENGTH=2048`, `wallpaper_id <= 128`, `data:image/* <= 64KB`, `4MB` per-user total byte cap, pagination) and added `MAX_UPLOAD_FILES_PER_USER=1000` + pagination on `/api/v1/uploads`.
  - Fixed `POST /api/v1/share` rate-limit ordering (per-IP/user slot reservation before global anonymous bucket) and added `0006_shares_size_bytes.sql` to eliminate 128MB full-table scans on the single write pool.
  - Enforced security validation on `JWT_SECRET_PREVIOUS`, distinguished explicit empty `ALLOWED_EXTENSION_IDS=""` / `CORS_ORIGINS=""` from unset defaults, wrapped in-memory secrets with `zeroize::Zeroizing`, normalized `HOST=localhost` and default CORS ports, and blocked Alibaba Cloud (`100.100.100.200`), AWS IMDSv2 IPv6 (`fd00:ec2::254`), and Tencent/Azure metadata hostnames in `AllowPrivateService`.
  - Added PNG-in-ICO embedded frame dimension bomb validation, unified registration conflict messaging against account enumeration, bound cross-IP login failure tracking to canonical `user.id`, enforced `0o600` creation on Unix for `--init-env` and `--backup`, and added `frame-ancestors 'none'` + immutable `Cache-Control` to `/uploads/*`.
  - Hardened SVG sanitizer, raster EXIF seeking, Argon2id rate-limit TOCTOU guards, same-origin Cookie CSRF verification, and `Content-Security-Policy` / `Permissions-Policy` headers.
- **Supply Chain & Container Hardening**: Pinned all third-party GitHub Actions in `ci.yml` and `release.yml` to immutable 40-char commit SHAs (upgraded `aquasecurity/trivy-action` to `v0.36.0`); added empty-PVC Distroless `runtime-rootless` Trivy scanning & health smoke tests, docs-only UTF-8 no-BOM CI check, and cancellation-safe `ci-gate`; hardened `docker-entrypoint.sh` with `--` option terminators, strict POSIX `[ ... ] && [ ... ]`, single-file `--init-env` & `0:GID` ownership alignment, read-only (`0444`) upload tolerance and first-error stderr reporting; added POSIX UID mismatch guard, `0o600` backup output permissions, and `.tmp-*` failure cleanup to `scripts/backup-sqlite.mjs`; hardened `scripts/restore-sqlite.mjs` with post-commit cleanup isolation (never triggering reverse rollback), `--staging-dir`, POSIX root UID guard (`--allow-uid-mismatch`), and explicit rollback-rescue path logging.

### Changed & Fixed
- **Frontend Performance, A11y & UX**:
  - Eliminated `DesktopDndCoordinator` cold-start double-mount; fixed Bing auto-rotation overwriting manual wallpaper choices, `ModalHost` single-`Suspense` form unmount, `WallpaperModal` duplicate requests, and link tile CSS gradient rendering (`background` vs `backgroundColor`).
  - Removed WCAG 2.1.2 search-bar `Tab` keyboard trap (moved engine switching to `Alt+↑/↓` and `Ctrl/Cmd+[` or `]`, with opt-in legacy `tabSwitchEngine` setting) and added repo-wide IME `isComposing` Enter guards; fixed persistent `aria-live` toast region, `ContextMenu` inline-rename focus, mobile `TopBar` keyboard navigation, and `ModalErrorBoundary` focus trap.
  - Unified three-way `mergeDesktopConfigsCore` across cross-tab and 409 cloud sync, fixed 409 conflict modal messaging (`guest_login` vs `version_conflict`), added Service Worker relay (`FLUSH_CLOUD_SYNC`) for `>= 60KB` tab-close saves, deduplicated extension metadata writes to prevent idle SW wakeups, split `wallpaperCacheWriter.ts` & lazy-loaded `cssSafety.ts`, added orphan IndexedDB icon cleanup, and refactored 11 oversized UI components plus backend `db/` and `hotlist/parsers/`.
  - Replaced hardcoded `v1.2.0` in the About panel with build-time `__WEBDESK_APP_VERSION__`; fixed Firefox default-origin permission re-request in `useServerEndpointForm` and added prerequisite `pnpm build:extension` to root `pnpm pack:firefox`; refined `scripts/dev-all.mjs` with a 2-second Windows graceful `Ctrl+C` shutdown window, child `close` draining, and non-mutating exit-code returns; fixed `.tsx` generic arrow function parsing in `scripts/lint-check.mjs` and expanded `scripts/check-shared-constants.mjs` coverage (`API_ERROR_REASON_CODES`, `AUTH_LOGIN_SUCCESS_PER_MIN`, `MAX_ACTIVE_SESSIONS_PER_USER`, `MAX_SESSIONS_LIST_LIMIT`); audited `frontend/public/sw.js` in Biome and `lint-check.mjs`; replaced top-level `paths-ignore` in `ci.yml` with path-filter + gate job; normalized lowercase GHCR repository names in `release.yml`.

## [1.0.0] - 2026-12-08

### Added
- Initial full-stack release of WebDesk Cloud Desktop:
  - Rust backend (Axum 0.8 + Tokio + SQLx 0.8 + SQLite WAL dual-pool, 11 core tables).
  - React 19 + Vite 6 + Tailwind CSS v4 frosted-glass Web SPA with 10 built-in widgets and 17-category / 161-site directory.
  - Chrome / Edge Manifest V3 extension (New Tab, Popup quick bookmarking, Context Menus, Options, optional `bookmarks`/`management`/host permissions).
  - Multi-arch GHCR Docker images (`linux/amd64`, `linux/arm64`) with `read_only`, `cap_drop: ALL`, and `runtime-rootless` target.
  - Cross-platform zero-dependency Node.js 22 operational scripts (`init-env.mjs`, `dev-all.mjs`, `backup-sqlite.mjs`, `restore-sqlite.mjs`, `lint-check.mjs`, `check-shared-constants.mjs`).

[Unreleased]: https://github.com/woodnaonly/webdesk/compare/v2.0.0...HEAD
[2.0.0]: https://github.com/woodnaonly/webdesk/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/woodnaonly/webdesk/releases/tag/v1.0.0
