use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use sqlx::SqlitePool;
use tokio::sync::{watch, Mutex, RwLock, Semaphore};

use crate::{
    config::AppConfig,
    db,
    error::AppError,
    infra::{memory_cache::exceeds_json_byte_limit, rate_limit},
    net_guard, seed,
};

pub use crate::infra::{
    circuit_breaker::{
        UpstreamCircuitBreaker, MAX_UPSTREAM_BREAKER_ENTRIES, UPSTREAM_BREAKER_COOLDOWN,
        UPSTREAM_BREAKER_FAILURE_THRESHOLD,
    },
    maintenance::{
        spawn_cache_cleanup_task, spawn_session_touch_flush_task, CACHE_CLEANUP_INTERVAL_SECS,
        SESSION_TOUCH_FLUSH_INTERVAL_SECS,
    },
    memory_cache::{
        BoundedMemoryCache, MemoryCacheEntry, MAX_MEMORY_CACHE_ENTRIES,
        MAX_MEMORY_CACHE_ENTRY_BYTES, MAX_MEMORY_CACHE_TOTAL_BYTES, MAX_MEMORY_CACHE_TTL_SECS,
    },
    metrics::AppMetrics,
    rate_limit::{
        AuthRateLimiter, ShardedRateLimiter, AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN,
        AUTH_RATE_LIMIT_CAPACITY, DEFAULT_AUTH_RATE_LIMIT_SHARDS, DEFAULT_RATE_LIMIT_SHARDS,
        MAX_LOGIN_FAILURES_PER_WINDOW, MAX_LOGIN_GLOBAL_ACCOUNT_FAILURES_PER_WINDOW,
        MAX_LOGIN_IP_FAILURES_PER_WINDOW, MAX_PASSWORD_FAILURES_PER_WINDOW, MAX_RATE_LIMIT_KEYS,
        MAX_SHARES_PER_WINDOW, METRICS_RATE_LIMIT_CAPACITY, PROXY_RATE_LIMIT_CAPACITY,
        SEARCH_RATE_LIMIT_CAPACITY, SHARE_RATE_LIMIT_CAPACITY, SHARE_WINDOW,
        UPLOAD_RATE_LIMIT_CAPACITY, WIDGET_RATE_LIMIT_CAPACITY, WRITE_RATE_LIMIT_CAPACITY,
    },
};

use super::presets::PresetsFile;

pub const MAX_AUTH_USER_CACHE_ENTRIES: usize = 2048;
pub const AUTH_USER_CACHE_TTL: Duration = Duration::from_secs(45);
pub const MAX_SESSION_CACHE_ENTRIES: usize = 4096;
pub const SESSION_CACHE_TTL: Duration = Duration::from_secs(30);
pub const MAX_MISSING_SESSION_CACHE_ENTRIES: usize = 2048;
pub const MISSING_SESSION_CACHE_TTL: Duration = Duration::from_secs(30);
pub const MAX_PENDING_SESSION_TOUCHES: usize = 4096;
pub const SESSION_LAST_SEEN_THROTTLE: Duration = Duration::from_secs(60);
pub const MAX_CONCURRENT_DIRECTORY_PROBES: usize = 16;
pub const MAX_CONCURRENT_UPLOADS_PER_USER: usize = 6;
pub const ARGON2_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(5);
pub const MAX_SINGLEFLIGHT_LOCKS: usize = 4096;
pub const HEALTH_PROBE_CACHE_TTL: Duration = Duration::from_secs(10);
pub const SHUTDOWN_CLEANUP_JOIN_TIMEOUT: Duration = Duration::from_secs(5);

const SINGLEFLIGHT_CLEANUP_THRESHOLD: usize = 256;
// Kept in sync with `infra::rate_limit::MAX_REGISTERS_PER_WINDOW` (checked by contract_parity.rs).
const MAX_REGISTERS_PER_WINDOW: usize = 15;
const _: () = assert!(MAX_REGISTERS_PER_WINDOW == rate_limit::MAX_REGISTERS_PER_WINDOW);

#[derive(Debug, Clone)]
pub struct AuthUserCacheEntry {
    pub username: Option<String>,
    pub role: String,
    pub disabled: bool,
    pub token_version: i64,
    pub expires_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthCacheLookup {
    Hit {
        username: String,
        role: String,
        disabled: bool,
        token_version: i64,
    },
    /// Monotonic version-floor tombstone written on invalidation (logout / password change / demote)
    /// to prevent concurrent stale reads from backfilling older `token_version` values.
    VersionFloor(i64),
    /// Disabled-account tombstone so existing tokens immediately receive `403 ACCOUNT_DISABLED`.
    Disabled(i64),
    Miss,
}

#[derive(Debug)]
pub struct SessionCacheEntry {
    pub user_id: Option<String>,
    pub expires_at: DateTime<Utc>,
    pub revoked: bool,
    pub cached_until: Instant,
    /// Monotonic millisecond timestamp (`ms_since_start + 1`, `0` = never touched) used with
    /// lock-free `compare_exchange` to elect a single winner per 60s throttle window.
    pub last_seen_touched_ms: AtomicU64,
}

impl Clone for SessionCacheEntry {
    fn clone(&self) -> Self {
        Self {
            user_id: self.user_id.clone(),
            expires_at: self.expires_at,
            revoked: self.revoked,
            cached_until: self.cached_until,
            last_seen_touched_ms: AtomicU64::new(self.last_seen_touched_ms.load(Ordering::Relaxed)),
        }
    }
}

/// RAII guard for per-user concurrent upload throttling (prevents temp-disk amplification).
pub struct UserUploadConcurrencyGuard<'a> {
    state: &'a AppState,
    user_id: String,
}

impl Drop for UserUploadConcurrencyGuard<'_> {
    fn drop(&mut self) {
        let mut map = self
            .state
            .upload_inflight_per_user
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(count) = map.get_mut(&self.user_id) {
            if *count <= 1 {
                map.remove(&self.user_id);
            } else {
                *count -= 1;
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionCacheLookup {
    Active {
        user_id: String,
        expires_at: DateTime<Utc>,
        needs_last_seen_touch: bool,
    },
    Revoked,
    Miss,
}

pub struct AppState {
    pub db: SqlitePool,
    pub read_db: SqlitePool,
    pub config: AppConfig,
    pub runtime_settings: RwLock<db::RuntimeSettings>,
    pub presets: Arc<PresetsFile>,
    pub http_client: reqwest::Client,
    pub icon_http_client: reqwest::Client,
    pub daily_hot_http_client: reqwest::Client,
    pub argon2_semaphore: Arc<Semaphore>,
    pub directory_probe_semaphore: Arc<Semaphore>,
    pub memory_cache: RwLock<BoundedMemoryCache>,
    pub auth_user_cache: RwLock<HashMap<String, AuthUserCacheEntry>>,
    pub session_cache: RwLock<HashMap<String, SessionCacheEntry>>,
    pub missing_session_cache: RwLock<HashMap<String, Instant>>,
    pending_session_touches: std::sync::Mutex<HashMap<String, String>>,
    upload_inflight_per_user: std::sync::Mutex<HashMap<String, usize>>,
    pub upstream_breaker: UpstreamCircuitBreaker,
    singleflight_locks: std::sync::Mutex<HashMap<String, Arc<Mutex<()>>>>,
    cache_access_seq: AtomicU64,
    pub auth_rate_limiter: AuthRateLimiter,
    pub share_rate_limiter: ShardedRateLimiter,
    pub proxy_rate_limiter: ShardedRateLimiter,
    pub search_rate_limiter: ShardedRateLimiter,
    pub widget_rate_limiter: ShardedRateLimiter,
    pub upload_rate_limiter: ShardedRateLimiter,
    pub write_rate_limiter: ShardedRateLimiter,
    pub metrics_rate_limiter: ShardedRateLimiter,
    pub admin_rate_limiter: ShardedRateLimiter,
    pub backup_lock: Mutex<()>,
    pub metrics: Arc<AppMetrics>,
    pub started_at: Instant,
    pub started_at_utc: String,
    health_probe_cache: Mutex<Option<(Instant, bool)>>,
    db_write_probe_cache: Mutex<Option<(Instant, bool)>>,
    shutdown_tx: watch::Sender<bool>,
    cleanup_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    session_flush_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl AppState {
    pub fn new(db: SqlitePool, config: AppConfig) -> Self {
        let presets = seed::load_presets_with_fallback(&config.presets_path)
            .unwrap_or_else(|_| PresetsFile::default());
        Self::new_with_presets(db, config, Arc::new(presets))
    }

    pub fn new_with_presets(db: SqlitePool, config: AppConfig, presets: Arc<PresetsFile>) -> Self {
        let read_db = db.clone();
        Self::new_with_pools(db, read_db, config, presets)
    }

    pub fn try_new_with_pools(
        db: SqlitePool,
        read_db: SqlitePool,
        config: AppConfig,
        presets: Arc<PresetsFile>,
    ) -> Result<Self, AppError> {
        let http_client = net_guard::build_general_http_client()
            .map_err(|e| AppError::Internal(format!("build general HTTP client failed: {e}")))?;
        let icon_http_client = net_guard::build_icon_http_client(5)
            .map_err(|e| AppError::Internal(format!("build icon HTTP client failed: {e}")))?;
        let daily_hot_http_client = net_guard::build_daily_hot_http_client()
            .map_err(|e| AppError::Internal(format!("build daily hot HTTP client failed: {e}")))?;
        let argon2_semaphore = Arc::new(Semaphore::new(config.argon2_max_concurrency.max(1)));
        let directory_probe_semaphore =
            Arc::new(Semaphore::new(MAX_CONCURRENT_DIRECTORY_PROBES.max(1)));
        let (shutdown_tx, _) = watch::channel(false);
        let initial_runtime_settings = db::RuntimeSettings::from_config(&config);

        Ok(Self {
            db,
            read_db,
            config,
            runtime_settings: RwLock::new(initial_runtime_settings),
            presets,
            http_client,
            icon_http_client,
            daily_hot_http_client,
            argon2_semaphore,
            directory_probe_semaphore,
            memory_cache: RwLock::new(BoundedMemoryCache::new()),
            auth_user_cache: RwLock::new(HashMap::new()),
            session_cache: RwLock::new(HashMap::new()),
            missing_session_cache: RwLock::new(HashMap::new()),
            pending_session_touches: std::sync::Mutex::new(HashMap::new()),
            upload_inflight_per_user: std::sync::Mutex::new(HashMap::new()),
            upstream_breaker: UpstreamCircuitBreaker::new(),
            singleflight_locks: std::sync::Mutex::new(HashMap::new()),
            cache_access_seq: AtomicU64::new(1),
            auth_rate_limiter: AuthRateLimiter::new(
                DEFAULT_AUTH_RATE_LIMIT_SHARDS,
                AUTH_RATE_LIMIT_CAPACITY,
            ),
            share_rate_limiter: ShardedRateLimiter::new(
                DEFAULT_RATE_LIMIT_SHARDS,
                SHARE_RATE_LIMIT_CAPACITY,
            ),
            proxy_rate_limiter: ShardedRateLimiter::new(
                DEFAULT_RATE_LIMIT_SHARDS,
                PROXY_RATE_LIMIT_CAPACITY,
            ),
            search_rate_limiter: ShardedRateLimiter::new(
                DEFAULT_RATE_LIMIT_SHARDS,
                SEARCH_RATE_LIMIT_CAPACITY,
            ),
            widget_rate_limiter: ShardedRateLimiter::new(
                DEFAULT_RATE_LIMIT_SHARDS,
                WIDGET_RATE_LIMIT_CAPACITY,
            ),
            upload_rate_limiter: ShardedRateLimiter::new(
                DEFAULT_AUTH_RATE_LIMIT_SHARDS,
                UPLOAD_RATE_LIMIT_CAPACITY,
            ),
            write_rate_limiter: ShardedRateLimiter::new(
                DEFAULT_AUTH_RATE_LIMIT_SHARDS,
                WRITE_RATE_LIMIT_CAPACITY,
            ),
            metrics_rate_limiter: ShardedRateLimiter::new(
                DEFAULT_AUTH_RATE_LIMIT_SHARDS,
                METRICS_RATE_LIMIT_CAPACITY,
            ),
            admin_rate_limiter: ShardedRateLimiter::new(
                DEFAULT_AUTH_RATE_LIMIT_SHARDS,
                WRITE_RATE_LIMIT_CAPACITY,
            ),
            backup_lock: Mutex::new(()),
            metrics: Arc::new(AppMetrics::default()),
            started_at: Instant::now(),
            started_at_utc: db::utc_now_rfc3339(),
            health_probe_cache: Mutex::new(None),
            db_write_probe_cache: Mutex::new(None),
            shutdown_tx,
            cleanup_task: Mutex::new(None),
            session_flush_task: Mutex::new(None),
        })
    }

    pub fn new_with_pools(
        db: SqlitePool,
        read_db: SqlitePool,
        config: AppConfig,
        presets: Arc<PresetsFile>,
    ) -> Self {
        Self::try_new_with_pools(db, read_db, config, presets)
            .expect("initialize AppState HTTP clients")
    }

    pub fn subscribe_shutdown(&self) -> watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }

    pub async fn register_cleanup_task(&self, handle: tokio::task::JoinHandle<()>) {
        *self.cleanup_task.lock().await = Some(handle);
    }

    pub async fn register_session_flush_task(&self, handle: tokio::task::JoinHandle<()>) {
        *self.session_flush_task.lock().await = Some(handle);
    }

    /// Acquire a per-user in-flight upload concurrency slot (capped at `MAX_CONCURRENT_UPLOADS_PER_USER`).
    pub fn try_acquire_user_upload_slot(
        &self,
        user_id: &str,
    ) -> Option<UserUploadConcurrencyGuard<'_>> {
        let mut map = self
            .upload_inflight_per_user
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let entry = map.entry(user_id.to_string()).or_insert(0);
        if *entry >= MAX_CONCURRENT_UPLOADS_PER_USER {
            return None;
        }
        *entry += 1;
        Some(UserUploadConcurrencyGuard {
            state: self,
            user_id: user_id.to_string(),
        })
    }

    /// Cached, serialized (singleflight) disk writability probe for `/api/v1/health`.
    /// Probes the isolated upload temp directory (never writing probe files inside `ServeDir`'s `upload_dir`)
    /// and caches the result for `HEALTH_PROBE_CACHE_TTL` (10s) to prevent unthrottled IOPS DoS.
    pub async fn cached_upload_dir_writable(&self) -> bool {
        let mut cache = self.health_probe_cache.lock().await;
        let now = Instant::now();
        if let Some((checked_at, writable)) = *cache {
            if now.saturating_duration_since(checked_at) < HEALTH_PROBE_CACHE_TTL {
                return writable;
            }
        }

        let upload_dir = std::path::Path::new(&self.config.upload_dir);
        let temp_dir = db::upload_temp_dir(upload_dir);
        let upload_dir_ok = tokio::fs::metadata(upload_dir)
            .await
            .is_ok_and(|m| m.is_dir());
        let writable = upload_dir_ok && crate::probe_dir_writable(&temp_dir).await.is_ok();
        *cache = Some((Instant::now(), writable));
        writable
    }

    /// Cached, serialized (singleflight) real SQLite write probe (`BEGIN IMMEDIATE; ROLLBACK`)
    /// for `/api/v1/health`, cached for `HEALTH_PROBE_CACHE_TTL` (10s).
    pub async fn cached_db_writable(&self) -> bool {
        if self.db.is_closed() || self.read_db.is_closed() {
            return false;
        }
        let mut cache = self.db_write_probe_cache.lock().await;
        let now = Instant::now();
        if let Some((checked_at, writable)) = *cache {
            if now.saturating_duration_since(checked_at) < HEALTH_PROBE_CACHE_TTL {
                return writable;
            }
        }
        let writable = db::probe_db_writable(&self.db).await;
        *cache = Some((Instant::now(), writable));
        writable
    }

    pub async fn invalidate_health_probe_cache(&self) {
        *self.health_probe_cache.lock().await = None;
        *self.db_write_probe_cache.lock().await = None;
    }

    /// Gracefully stop background maintenance tasks (with timeout guard), flush pending coalesced
    /// session `last_seen_at` touches, run `PRAGMA optimize`, and close read and write SQLite pools in order.
    pub async fn shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
        for task_slot in [&self.cleanup_task, &self.session_flush_task] {
            if let Some(mut handle) = task_slot.lock().await.take() {
                match tokio::time::timeout(SHUTDOWN_CLEANUP_JOIN_TIMEOUT, &mut handle).await {
                    Ok(_) => {}
                    Err(_) => {
                        tracing::warn!(
                            timeout_secs = SHUTDOWN_CLEANUP_JOIN_TIMEOUT.as_secs(),
                            "Background maintenance task did not finish within shutdown timeout; aborting"
                        );
                        handle.abort();
                    }
                }
            }
        }
        if !self.db.is_closed() {
            if let Err(err) = self.flush_pending_session_touches().await {
                tracing::debug!(error = %err, "Final session last_seen_at flush during shutdown skipped");
            }
            if let Err(err) = db::optimize_db(&self.db).await {
                tracing::debug!(error = %err, "PRAGMA optimize during shutdown skipped");
            }
        }
        self.read_db.close().await;
        if !self.db.is_closed() {
            if let Err(err) = db::wal_checkpoint_truncate(&self.db).await {
                tracing::debug!(error = %err, "PRAGMA wal_checkpoint(TRUNCATE) during shutdown skipped");
            }
        }
        self.db.close().await;
    }

    fn ensure_auth_cache_capacity(
        guard: &mut HashMap<String, AuthUserCacheEntry>,
        user_id: &str,
        now: Instant,
    ) {
        if guard.contains_key(user_id) || guard.len() < MAX_AUTH_USER_CACHE_ENTRIES {
            return;
        }
        guard.retain(|_, entry| entry.expires_at > now);
        while guard.len() >= MAX_AUTH_USER_CACHE_ENTRIES {
            // Prefer evicting normal cached entries before active revocation tombstones
            let evict_key = guard
                .iter()
                .filter(|(_, entry)| entry.username.is_some())
                .min_by_key(|(_, entry)| entry.expires_at)
                .or_else(|| guard.iter().min_by_key(|(_, entry)| entry.expires_at))
                .map(|(k, _)| k.clone());
            if let Some(key) = evict_key {
                guard.remove(&key);
            } else {
                break;
            }
        }
    }

    pub async fn lookup_cached_auth_user(&self, user_id: &str) -> AuthCacheLookup {
        let now = Instant::now();
        let guard = self.auth_user_cache.read().await;
        let Some(entry) = guard.get(user_id) else {
            return AuthCacheLookup::Miss;
        };
        if entry.expires_at <= now {
            return AuthCacheLookup::Miss;
        }
        match &entry.username {
            Some(username) => AuthCacheLookup::Hit {
                username: username.clone(),
                role: entry.role.clone(),
                disabled: entry.disabled,
                token_version: entry.token_version,
            },
            None if entry.disabled => AuthCacheLookup::Disabled(entry.token_version),
            None => AuthCacheLookup::VersionFloor(entry.token_version),
        }
    }

    pub async fn get_cached_auth_user(&self, user_id: &str) -> Option<(String, i64)> {
        match self.lookup_cached_auth_user(user_id).await {
            AuthCacheLookup::Hit {
                username,
                token_version,
                ..
            } => Some((username, token_version)),
            AuthCacheLookup::VersionFloor(_)
            | AuthCacheLookup::Disabled(_)
            | AuthCacheLookup::Miss => None,
        }
    }

    /// Monotonically cache `(username, role, disabled, token_version)` for `user_id`.
    /// Rejects stale concurrent backfills where `token_version < existing.token_version`,
    /// returning `(effective_token_version, effective_disabled)`.
    pub async fn set_cached_auth_user_full(
        &self,
        user_id: String,
        username: String,
        role: String,
        disabled: bool,
        token_version: i64,
    ) -> (i64, bool) {
        let now = Instant::now();
        let expires_at = now + AUTH_USER_CACHE_TTL;
        let mut guard = self.auth_user_cache.write().await;

        if let Some(existing) = guard.get(&user_id) {
            if existing.expires_at > now && token_version < existing.token_version {
                return (existing.token_version, existing.disabled);
            }
        }

        Self::ensure_auth_cache_capacity(&mut guard, &user_id, now);

        guard.insert(
            user_id,
            AuthUserCacheEntry {
                username: Some(username),
                role,
                disabled,
                token_version,
                expires_at,
            },
        );
        (token_version, disabled)
    }

    /// Backward-compatible wrapper caching `(username, token_version)` with default `"user"` role.
    pub async fn set_cached_auth_user(
        &self,
        user_id: String,
        username: String,
        token_version: i64,
    ) -> i64 {
        self.set_cached_auth_user_full(user_id, username, "user".to_string(), false, token_version)
            .await
            .0
    }

    /// Invalidate cached auth user while pinning a short-lived monotonic `new_token_version`
    /// floor so in-flight DB reads cannot backfill an older `token_version`.
    pub async fn invalidate_auth_cache_with_version(&self, user_id: &str, new_token_version: i64) {
        let now = Instant::now();
        let expires_at = now + AUTH_USER_CACHE_TTL;
        let mut guard = self.auth_user_cache.write().await;

        let effective_floor = guard
            .get(user_id)
            .filter(|entry| entry.expires_at > now)
            .map(|entry| entry.token_version.max(new_token_version))
            .unwrap_or(new_token_version);

        Self::ensure_auth_cache_capacity(&mut guard, user_id, now);

        guard.insert(
            user_id.to_string(),
            AuthUserCacheEntry {
                username: None,
                role: "user".to_string(),
                disabled: false,
                token_version: effective_floor,
                expires_at,
            },
        );
    }

    /// Plant a disabled-account tombstone with monotonic `new_token_version` so existing tokens
    /// immediately receive `403 ACCOUNT_DISABLED`.
    pub async fn invalidate_auth_cache_disabled(&self, user_id: &str, new_token_version: i64) {
        let now = Instant::now();
        let expires_at = now + AUTH_USER_CACHE_TTL;
        let mut guard = self.auth_user_cache.write().await;

        let effective_floor = guard
            .get(user_id)
            .filter(|entry| entry.expires_at > now)
            .map(|entry| entry.token_version.max(new_token_version))
            .unwrap_or(new_token_version);

        Self::ensure_auth_cache_capacity(&mut guard, user_id, now);

        guard.insert(
            user_id.to_string(),
            AuthUserCacheEntry {
                username: None,
                role: "user".to_string(),
                disabled: true,
                token_version: effective_floor,
                expires_at,
            },
        );
    }

    pub async fn invalidate_auth_cache(&self, user_id: &str) {
        let now = Instant::now();
        let mut guard = self.auth_user_cache.write().await;
        if let Some(existing) = guard.get_mut(user_id) {
            if existing.expires_at > now {
                // Convert to version-floor tombstone while preserving monotonic token_version
                existing.username = None;
                existing.disabled = false;
                existing.expires_at = now + AUTH_USER_CACHE_TTL;
                return;
            }
        }
        guard.remove(user_id);
    }

    pub async fn prune_expired_auth_cache(&self) {
        let now = Instant::now();
        self.auth_user_cache
            .write()
            .await
            .retain(|_, entry| entry.expires_at > now);
    }

    fn ensure_session_cache_capacity(
        guard: &mut HashMap<String, SessionCacheEntry>,
        session_id: &str,
        now: Instant,
    ) {
        if guard.contains_key(session_id) || guard.len() < MAX_SESSION_CACHE_ENTRIES {
            return;
        }
        guard.retain(|_, entry| entry.cached_until > now);
        while guard.len() >= MAX_SESSION_CACHE_ENTRIES {
            // Prefer evicting active cached entries before active revocation tombstones
            let evict_key = guard
                .iter()
                .filter(|(_, entry)| !entry.revoked)
                .min_by_key(|(_, entry)| entry.cached_until)
                .or_else(|| guard.iter().min_by_key(|(_, entry)| entry.cached_until))
                .map(|(k, _)| k.clone());
            if let Some(key) = evict_key {
                guard.remove(&key);
            } else {
                break;
            }
        }
    }

    fn monotonic_ms(&self, now: Instant) -> u64 {
        (now.saturating_duration_since(self.started_at).as_millis() as u64).saturating_add(1)
    }

    pub async fn lookup_cached_session(&self, session_id: &str) -> SessionCacheLookup {
        let now = Instant::now();
        let guard = self.session_cache.read().await;
        let Some(entry) = guard.get(session_id) else {
            return SessionCacheLookup::Miss;
        };
        if entry.cached_until <= now {
            return SessionCacheLookup::Miss;
        }
        if entry.revoked {
            return SessionCacheLookup::Revoked;
        }
        let Some(ref user_id) = entry.user_id else {
            return SessionCacheLookup::Revoked;
        };
        let needs_last_seen_touch = if entry.expires_at > Utc::now() {
            let now_ms = self.monotonic_ms(now);
            let throttle_ms = SESSION_LAST_SEEN_THROTTLE.as_millis() as u64;
            loop {
                let prev = entry.last_seen_touched_ms.load(Ordering::Acquire);
                if prev != 0 && now_ms.saturating_sub(prev) < throttle_ms {
                    break false;
                }
                match entry.last_seen_touched_ms.compare_exchange(
                    prev,
                    now_ms,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                ) {
                    Ok(_) => break true,
                    Err(_) => continue,
                }
            }
        } else {
            false
        };
        SessionCacheLookup::Active {
            user_id: user_id.clone(),
            expires_at: entry.expires_at,
            needs_last_seen_touch,
        }
    }

    /// Cache an active session lookup result unless an unexpired revocation tombstone already exists.
    /// Returns `false` if a revocation tombstone blocked the backfill.
    pub async fn set_cached_session(
        &self,
        session_id: String,
        user_id: String,
        expires_at: DateTime<Utc>,
        touched_now: bool,
    ) -> bool {
        let now = Instant::now();
        let touched_ms = if touched_now {
            self.monotonic_ms(now)
        } else {
            0
        };
        let mut guard = self.session_cache.write().await;
        if let Some(existing) = guard.get(&session_id) {
            if existing.cached_until > now && existing.revoked {
                return false;
            }
        }
        Self::ensure_session_cache_capacity(&mut guard, &session_id, now);
        guard.insert(
            session_id,
            SessionCacheEntry {
                user_id: Some(user_id),
                expires_at,
                revoked: false,
                cached_until: now + SESSION_CACHE_TTL,
                last_seen_touched_ms: AtomicU64::new(touched_ms),
            },
        );
        true
    }

    pub async fn mark_session_last_seen_touched(&self, session_id: &str) {
        let now_ms = self.monotonic_ms(Instant::now());
        let guard = self.session_cache.read().await;
        if let Some(entry) = guard.get(session_id) {
            if !entry.revoked {
                entry.last_seen_touched_ms.store(now_ms, Ordering::Release);
            }
        }
    }

    /// Enqueue a coalesced `(sid, rfc3339_ts)` update into the bounded in-memory batch buffer
    /// (max `MAX_PENDING_SESSION_TOUCHES` = 4096) for periodic 20s background batch write.
    pub fn queue_session_last_seen_touch(&self, session_id: &str, rfc3339_ts: String) {
        let mut pending = self
            .pending_session_touches
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if pending.contains_key(session_id) || pending.len() < MAX_PENDING_SESSION_TOUCHES {
            pending.insert(session_id.to_string(), rfc3339_ts);
        }
    }

    /// Drain and flush all queued session `last_seen_at` touches into SQLite in one `BEGIN IMMEDIATE` tx.
    pub async fn flush_pending_session_touches(&self) -> Result<u64, sqlx::Error> {
        let batch: Vec<(String, String)> = {
            let mut pending = self
                .pending_session_touches
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if pending.is_empty() {
                return Ok(0);
            }
            std::mem::take(&mut *pending).into_iter().collect()
        };
        db::batch_update_session_last_seen(&self.db, &batch).await
    }

    pub fn pending_session_touches_len(&self) -> usize {
        self.pending_session_touches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len()
    }

    /// Check whether `session_id` is in the separate short-TTL negative cache for purged/missing DB rows.
    pub async fn is_cached_missing_session(&self, session_id: &str) -> bool {
        let now = Instant::now();
        let guard = self.missing_session_cache.read().await;
        guard
            .get(session_id)
            .is_some_and(|&expires_at| expires_at > now)
    }

    /// Record a signed-but-missing `sid` in a separate bounded negative cache so forged/purged `sid`s
    /// never evict active sessions or revocation tombstones from `session_cache`.
    pub async fn set_cached_missing_session(&self, session_id: String) {
        let now = Instant::now();
        let expires_at = now + MISSING_SESSION_CACHE_TTL;
        let mut guard = self.missing_session_cache.write().await;
        if !guard.contains_key(&session_id) && guard.len() >= MAX_MISSING_SESSION_CACHE_ENTRIES {
            guard.retain(|_, exp| *exp > now);
            while guard.len() >= MAX_MISSING_SESSION_CACHE_ENTRIES {
                if let Some(evict_key) = guard
                    .iter()
                    .min_by_key(|(_, exp)| *exp)
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&evict_key);
                } else {
                    break;
                }
            }
        }
        guard.insert(session_id, expires_at);
    }

    /// Plant a short-lived revocation tombstone for `session_id` so concurrent stale reads
    /// cannot backfill an already-revoked session.
    pub async fn invalidate_session_cache(&self, session_id: &str) {
        let now = Instant::now();
        let mut guard = self.session_cache.write().await;
        Self::ensure_session_cache_capacity(&mut guard, session_id, now);
        guard.insert(
            session_id.to_string(),
            SessionCacheEntry {
                user_id: None,
                expires_at: Utc::now(),
                revoked: true,
                cached_until: now + SESSION_CACHE_TTL,
                last_seen_touched_ms: AtomicU64::new(0),
            },
        );
        drop(guard);

        self.pending_session_touches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
    }

    /// Mark all cached sessions belonging to `user_id` (optionally excluding `keep_session_id`)
    /// as revoked tombstones.
    ///
    /// For password change / account deletion (`revoked_ids` empty), `users.token_version` +
    /// `auth_user_cache` `VersionFloor` already invalidates all prior tokens, so only existing
    /// cached entries are marked revoked without flooding cold IDs into global `session_cache`.
    /// For `revoke-others` (`revoked_ids` bounded to `<= MAX_ACTIVE_SESSIONS_PER_USER`), lightweight
    /// tombstones are planted; if a legacy account exceeds the cap, only existing cache entries are updated.
    pub async fn invalidate_user_sessions_cache(
        &self,
        user_id: &str,
        keep_session_id: Option<&str>,
        revoked_ids: &[String],
    ) {
        let now = Instant::now();
        let until = now + SESSION_CACHE_TTL;
        let mut guard = self.session_cache.write().await;
        let mut sids_to_drop_touch: Vec<String> = Vec::new();

        for (sid, entry) in guard.iter_mut() {
            if keep_session_id.is_some_and(|keep| keep == sid.as_str()) {
                continue;
            }
            if entry.user_id.as_deref() == Some(user_id) {
                entry.user_id = None;
                entry.revoked = true;
                entry.cached_until = until;
                entry.last_seen_touched_ms.store(0, Ordering::Release);
                sids_to_drop_touch.push(sid.clone());
            }
        }

        let max_cold_insert = db::MAX_ACTIVE_SESSIONS_PER_USER.max(0) as usize;
        if !revoked_ids.is_empty() {
            if revoked_ids.len() <= max_cold_insert {
                for sid in revoked_ids {
                    if keep_session_id.is_some_and(|keep| keep == sid.as_str()) {
                        continue;
                    }
                    Self::ensure_session_cache_capacity(&mut guard, sid, now);
                    guard.insert(
                        sid.clone(),
                        SessionCacheEntry {
                            user_id: None,
                            expires_at: Utc::now(),
                            revoked: true,
                            cached_until: until,
                            last_seen_touched_ms: AtomicU64::new(0),
                        },
                    );
                    sids_to_drop_touch.push(sid.clone());
                }
            } else {
                for sid in revoked_ids {
                    if keep_session_id.is_some_and(|keep| keep == sid.as_str()) {
                        continue;
                    }
                    if let Some(entry) = guard.get_mut(sid) {
                        entry.user_id = None;
                        entry.revoked = true;
                        entry.cached_until = until;
                        entry.last_seen_touched_ms.store(0, Ordering::Release);
                        sids_to_drop_touch.push(sid.clone());
                    }
                }
            }
        }
        drop(guard);

        if !sids_to_drop_touch.is_empty() {
            let mut pending = self
                .pending_session_touches
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            for sid in sids_to_drop_touch {
                pending.remove(&sid);
            }
        }
    }

    pub async fn prune_expired_session_cache(&self) {
        let now = Instant::now();
        self.session_cache
            .write()
            .await
            .retain(|_, entry| entry.cached_until > now);
        self.missing_session_cache
            .write()
            .await
            .retain(|_, expires_at| *expires_at > now);
    }

    pub async fn prune_expired_memory_cache(&self) {
        let now = Utc::now();
        self.memory_cache.write().await.prune_expired(now);
    }

    pub async fn prune_expired_rate_limiters(&self) {
        self.auth_rate_limiter.prune_expired();
        self.share_rate_limiter.prune_expired();
        self.proxy_rate_limiter.prune_expired();
        self.search_rate_limiter.prune_expired();
        self.widget_rate_limiter.prune_expired();
        self.upload_rate_limiter.prune_expired();
        self.write_rate_limiter.prune_expired();
        self.metrics_rate_limiter.prune_expired();
        self.admin_rate_limiter.prune_expired();
    }

    /// Acquire a per-key async Mutex for coalescing concurrent upstream cache-miss requests (Singleflight).
    /// Automatically prunes idle entries and enforces `MAX_SINGLEFLIGHT_LOCKS` hard cap against DoS.
    pub fn acquire_singleflight(&self, key: &str) -> Arc<Mutex<()>> {
        let mut map = self
            .singleflight_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner());

        if let Some(existing) = map.get(key) {
            return Arc::clone(existing);
        }

        if map.len() >= SINGLEFLIGHT_CLEANUP_THRESHOLD {
            map.retain(|_, lock| Arc::strong_count(lock) > 1);
        }

        let lock = Arc::new(Mutex::new(()));
        if map.len() < MAX_SINGLEFLIGHT_LOCKS {
            map.insert(key.to_string(), Arc::clone(&lock));
        }
        lock
    }

    pub fn prune_idle_singleflight_locks(&self) {
        let mut map = self
            .singleflight_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.retain(|_, lock| Arc::strong_count(lock) > 1);
    }

    /// Zero-copy read of compact serialized JSON from L1 memory cache.
    pub async fn mem_cache_get_raw(&self, key: &str) -> Option<Arc<str>> {
        let now = Utc::now();
        let guard = self.memory_cache.read().await;
        let entry = guard.get(key).filter(|entry| entry.expires_at > now)?;
        let seq = self.cache_access_seq.fetch_add(1, Ordering::Relaxed);
        entry.last_access_seq.store(seq, Ordering::Relaxed);
        Some(Arc::clone(&entry.value_json))
    }

    /// Insert compact serialized JSON into L1 memory cache, enforcing both per-entry (`256KB`)
    /// and global total-byte (`32MB`) + entry-count (`2048`) budgets.
    pub async fn mem_cache_set_raw(&self, key: String, raw_json: String, ttl_secs: i64) {
        if raw_json.len() > MAX_MEMORY_CACHE_ENTRY_BYTES {
            tracing::debug!(
                cache_key = %key,
                bytes = raw_json.len(),
                max_bytes = MAX_MEMORY_CACHE_ENTRY_BYTES,
                "Skipping L1 memory cache insert for oversized entry"
            );
            return;
        }

        let now = Utc::now();
        let clamped_ttl = ttl_secs.clamp(1, MAX_MEMORY_CACHE_TTL_SECS);
        let expires_at = now + ChronoDuration::seconds(clamped_ttl);
        let seq = self.cache_access_seq.fetch_add(1, Ordering::Relaxed);
        let value_json: Arc<str> = Arc::from(raw_json);
        let mut guard = self.memory_cache.write().await;
        guard.insert(key, value_json, expires_at, seq, now);
    }

    pub async fn mem_cache_get(&self, key: &str) -> Option<Arc<serde_json::Value>> {
        let raw = self.mem_cache_get_raw(key).await?;
        let parsed: serde_json::Value = serde_json::from_str(raw.as_ref()).ok()?;
        Some(Arc::new(parsed))
    }

    pub async fn mem_cache_set(&self, key: String, value: serde_json::Value, ttl_secs: i64) {
        if exceeds_json_byte_limit(&value, MAX_MEMORY_CACHE_ENTRY_BYTES) {
            tracing::debug!(
                cache_key = %key,
                max_bytes = MAX_MEMORY_CACHE_ENTRY_BYTES,
                "Skipping L1 memory cache insert for oversized entry"
            );
            return;
        }
        let Ok(raw_json) = serde_json::to_string(&value) else {
            return;
        };
        self.mem_cache_set_raw(key, raw_json, ttl_secs).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn test_memory_cache_clamps_ttl_evicts_lru_and_enforces_entry_size_cap() {
        let pool = db::init_db("sqlite::memory:").await.unwrap();
        let state = AppState::new_with_presets(
            pool,
            AppConfig::default(),
            Arc::new(PresetsFile::default()),
        );

        // Oversized entry (> MAX_MEMORY_CACHE_ENTRY_BYTES) is skipped without polluting L1 RAM
        state
            .mem_cache_set(
                "oversized-entry".to_string(),
                json!({ "blob": "x".repeat(MAX_MEMORY_CACHE_ENTRY_BYTES + 128) }),
                60,
            )
            .await;
        assert!(state.mem_cache_get("oversized-entry").await.is_none());

        // 1. Insert entry 0 with a 24h TTL (86400s) -> must be clamped to <= 900s in memory
        state
            .mem_cache_set("long-ttl-0".to_string(), json!({"idx": 0}), 86_400)
            .await;
        {
            let guard = state.memory_cache.read().await;
            let entry0 = guard.get("long-ttl-0").unwrap();
            let remaining = (entry0.expires_at - Utc::now()).num_seconds();
            assert!(
                remaining <= MAX_MEMORY_CACHE_TTL_SECS && remaining > 800,
                "expected memory TTL clamped to ~900s, got {remaining}s"
            );
        }

        // Zero-copy Arc<str> sharing across raw L1 reads
        let first_ref = state.mem_cache_get_raw("long-ttl-0").await.unwrap();
        let second_ref = state.mem_cache_get_raw("long-ttl-0").await.unwrap();
        assert!(Arc::ptr_eq(&first_ref, &second_ref));

        // 2. Fill remaining capacity up to MAX_MEMORY_CACHE_ENTRIES with short-TTL (60s) hot items
        for i in 1..MAX_MEMORY_CACHE_ENTRIES {
            state
                .mem_cache_set(format!("short-ttl-{i}"), json!({"idx": i}), 60)
                .await;
        }
        assert_eq!(
            state.memory_cache.read().await.len(),
            MAX_MEMORY_CACHE_ENTRIES
        );

        // Touch `short-ttl-1` so it becomes recently accessed; `long-ttl-0` remains the oldest untouched (LRU)
        assert_eq!(
            state.mem_cache_get("short-ttl-1").await.as_deref(),
            Some(&json!({"idx": 1}))
        );

        // 3. Insert one more item -> must evict `long-ttl-0` (smallest last_access_seq), NOT `short-ttl-1`!
        state
            .mem_cache_set("new-hot-entry".to_string(), json!({"hot": true}), 30)
            .await;

        assert_eq!(
            state.memory_cache.read().await.len(),
            MAX_MEMORY_CACHE_ENTRIES
        );
        assert!(
            state.mem_cache_get("long-ttl-0").await.is_none(),
            "oldest untouched long-TTL entry must be evicted by LRU"
        );
        assert_eq!(
            state.mem_cache_get("short-ttl-1").await.as_deref(),
            Some(&json!({"idx": 1})),
            "recently accessed short-TTL entry must survive"
        );
        assert_eq!(
            state.mem_cache_get("new-hot-entry").await.as_deref(),
            Some(&json!({"hot": true}))
        );

        // 4. Total byte budget (32MB) MUST bound memory even when entry count < MAX_MEMORY_CACHE_ENTRIES
        let payload_200kb = "z".repeat(200 * 1024);
        for i in 0..220 {
            state
                .mem_cache_set_raw(
                    format!("big-entry-{i}"),
                    format!(r#"{{"blob":"{payload_200kb}"}}"#),
                    300,
                )
                .await;
        }
        let guard = state.memory_cache.read().await;
        assert!(
            guard.total_bytes() <= MAX_MEMORY_CACHE_TOTAL_BYTES,
            "L1 cache total_bytes ({}) must not exceed {} byte budget",
            guard.total_bytes(),
            MAX_MEMORY_CACHE_TOTAL_BYTES
        );
        assert!(
            guard.len() < 220,
            "byte budget eviction should cap large entries well below 220 (got {})",
            guard.len()
        );
    }

    #[test]
    fn test_dual_dimension_auth_rate_limiter_blocks_random_account_eviction_bypass() {
        let limiter = AuthRateLimiter::default();
        let attacker_ip = "198.51.100.44";

        // 9 failures on victim account -> still below 10 per-account limit
        for _ in 0..9 {
            assert!(limiter.check_login_ip_and_account(attacker_ip, "victim_user"));
            limiter.record_login_ip_and_account_failure(attacker_ip, "victim_user");
        }
        assert!(limiter.check_login_ip_and_account(attacker_ip, "victim_user"));

        // Attacker sprays random non-existent accounts from the same IP to try evicting `victim_user`:
        // hits IP-level cap (25 total failures: 9 + 16) and gets completely blocked!
        for i in 0..16 {
            let rand_acct = format!("nonexistent_{i}");
            assert!(limiter.check_login_ip_and_account(attacker_ip, &rand_acct));
            limiter.record_login_ip_and_account_failure(attacker_ip, &rand_acct);
        }

        // 26th attempt from same IP is rejected for BOTH random accounts and victim_user
        assert!(!limiter.check_login_ip_and_account(attacker_ip, "nonexistent_9999"));
        assert!(!limiter.check_login_ip_and_account(attacker_ip, "victim_user"));

        // Even a legitimate user from a DIFFERENT IP can still log into `victim_user` cleanly!
        assert!(limiter.check_login_ip_and_account("203.0.113.10", "victim_user"));
    }

    #[tokio::test]
    async fn test_auth_user_cache_and_singleflight_cleanup_and_hard_cap() {
        let pool = db::init_db("sqlite::memory:").await.unwrap();
        let state = AppState::new_with_presets(
            pool,
            AppConfig::default(),
            Arc::new(PresetsFile::default()),
        );

        state
            .set_cached_auth_user("u-1".to_string(), "alice".to_string(), 3)
            .await;
        assert_eq!(
            state.get_cached_auth_user("u-1").await,
            Some(("alice".to_string(), 3))
        );
        state.invalidate_auth_cache("u-1").await;
        assert!(state.get_cached_auth_user("u-1").await.is_none());

        // Singleflight shares the exact same Arc<Mutex<()>> while held, and prunes idle keys
        let l1 = state.acquire_singleflight("hot:v1:github");
        let l2 = state.acquire_singleflight("hot:v1:github");
        assert!(Arc::ptr_eq(&l1, &l2));
        drop(l1);
        drop(l2);

        state.prune_idle_singleflight_locks();
        assert_eq!(state.singleflight_locks.lock().unwrap().len(), 0);

        // Hard cap: even if MAX_SINGLEFLIGHT_LOCKS active handles are held, map size never exceeds cap
        let mut active_locks = Vec::with_capacity(MAX_SINGLEFLIGHT_LOCKS + 16);
        for idx in 0..(MAX_SINGLEFLIGHT_LOCKS + 16) {
            active_locks.push(state.acquire_singleflight(&format!("flood:{idx}")));
        }
        assert_eq!(
            state.singleflight_locks.lock().unwrap().len(),
            MAX_SINGLEFLIGHT_LOCKS
        );
        drop(active_locks);
        state.prune_idle_singleflight_locks();
        assert_eq!(state.singleflight_locks.lock().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn test_auth_user_cache_prevents_stale_backfill_race_after_invalidation() {
        let pool = db::init_db("sqlite::memory:").await.unwrap();
        let state = AppState::new_with_presets(
            pool,
            AppConfig::default(),
            Arc::new(PresetsFile::default()),
        );

        // 1. Warm cache with token_version = 0, then logout bumps to version = 1
        assert_eq!(
            state
                .set_cached_auth_user("u-race".to_string(), "alice".to_string(), 0)
                .await,
            0
        );
        state.invalidate_auth_cache_with_version("u-race", 1).await;
        assert!(state.get_cached_auth_user("u-race").await.is_none());
        assert_eq!(
            state.lookup_cached_auth_user("u-race").await,
            AuthCacheLookup::VersionFloor(1)
        );

        // 2. Stale concurrent read (from before logout) tries to backfill version = 0 -> MUST be rejected!
        assert_eq!(
            state
                .set_cached_auth_user("u-race".to_string(), "alice".to_string(), 0)
                .await,
            1
        );
        assert_eq!(
            state.lookup_cached_auth_user("u-race").await,
            AuthCacheLookup::VersionFloor(1)
        );

        // 3. Fresh read with version = 1 upgrades tombstone to active Hit(1)
        assert_eq!(
            state
                .set_cached_auth_user("u-race".to_string(), "alice".to_string(), 1)
                .await,
            1
        );
        assert_eq!(
            state.get_cached_auth_user("u-race").await,
            Some(("alice".to_string(), 1))
        );

        // 4. Stale backfill after Hit(1) STILL cannot downgrade version back to 0
        assert_eq!(
            state
                .set_cached_auth_user("u-race".to_string(), "alice".to_string(), 0)
                .await,
            1
        );
        assert_eq!(
            state.get_cached_auth_user("u-race").await,
            Some(("alice".to_string(), 1))
        );

        // 5. Cold cache invalidation also plants a version floor that blocks stale version = 0
        state.invalidate_auth_cache_with_version("u-cold", 2).await;
        assert_eq!(
            state
                .set_cached_auth_user("u-cold".to_string(), "bob".to_string(), 1)
                .await,
            2
        );
        assert_eq!(
            state.lookup_cached_auth_user("u-cold").await,
            AuthCacheLookup::VersionFloor(2)
        );
    }

    #[tokio::test]
    async fn test_app_state_sharded_rate_limiters_isolate_domains_and_prune() {
        let pool = db::init_db("sqlite::memory:").await.unwrap();
        let state = AppState::new_with_presets(
            pool,
            AppConfig::default(),
            Arc::new(PresetsFile::default()),
        );

        assert!(state.share_rate_limiter.check_and_record(
            "share:1.2.3.4",
            Duration::from_secs(60),
            1
        ));
        assert!(!state.share_rate_limiter.check_and_record(
            "share:1.2.3.4",
            Duration::from_secs(60),
            1
        ));
        assert!(state.search_rate_limiter.check_and_record(
            "search_suggest:1.2.3.4",
            Duration::from_millis(10),
            1
        ));
        assert!(state.widget_rate_limiter.check_and_record(
            "weather_anon:1.2.3.4",
            Duration::from_millis(10),
            1
        ));
        assert!(state.proxy_rate_limiter.check_and_record(
            "fetch_icon:ip:1.2.3.4",
            Duration::from_millis(10),
            1
        ));

        assert_eq!(state.share_rate_limiter.len(), 1);
        assert_eq!(state.search_rate_limiter.len(), 1);
        assert_eq!(state.widget_rate_limiter.len(), 1);
        assert_eq!(state.proxy_rate_limiter.len(), 1);

        tokio::time::sleep(Duration::from_millis(25)).await;
        state.prune_expired_rate_limiters().await;

        assert_eq!(state.share_rate_limiter.len(), 1);
        assert_eq!(state.search_rate_limiter.len(), 0);
        assert_eq!(state.widget_rate_limiter.len(), 0);
        assert_eq!(state.proxy_rate_limiter.len(), 0);
    }
}
