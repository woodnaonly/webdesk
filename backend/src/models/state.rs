use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Weak,
    },
    time::{Duration, Instant},
};

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use sqlx::SqlitePool;
use tokio::sync::{watch, Mutex, OwnedSemaphorePermit, RwLock, Semaphore};

use crate::{config::AppConfig, db, infra::rate_limit, net_guard, seed};

pub use crate::infra::rate_limit::{
    AuthRateLimiter, ShardedRateLimiter, DEFAULT_AUTH_RATE_LIMIT_SHARDS, DEFAULT_RATE_LIMIT_SHARDS,
    MAX_LOGIN_FAILURES_PER_WINDOW, MAX_LOGIN_IP_FAILURES_PER_WINDOW,
    MAX_PASSWORD_FAILURES_PER_WINDOW, MAX_RATE_LIMIT_KEYS, MAX_SHARES_PER_WINDOW, SHARE_WINDOW,
};

use super::presets::PresetsFile;

pub const MAX_MEMORY_CACHE_ENTRIES: usize = 2048;
pub const MAX_MEMORY_CACHE_ENTRY_BYTES: usize = 256 * 1024; // 256 KB per-entry L1 cap
pub const MAX_MEMORY_CACHE_TTL_SECS: i64 = 900; // 15-minute max TTL in memory cache (longer TTLs persist in SQLite)
pub const CACHE_CLEANUP_INTERVAL_SECS: u64 = 10 * 60; // Purge expired SQLite cache every 10 minutes
pub const MAX_AUTH_USER_CACHE_ENTRIES: usize = 2048;
pub const AUTH_USER_CACHE_TTL: Duration = Duration::from_secs(45);
pub const MAX_CONCURRENT_ANON_AI_STREAMS: usize = 6;
pub const MAX_CONCURRENT_ANON_AI_STREAMS_PER_IP: usize = 2;
pub const ARGON2_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(5);
pub const MAX_SINGLEFLIGHT_LOCKS: usize = 4096;
pub const HEALTH_PROBE_CACHE_TTL: Duration = Duration::from_secs(10);
pub const SHUTDOWN_CLEANUP_JOIN_TIMEOUT: Duration = Duration::from_secs(5);

/// Lightweight zero-dependency atomic metrics counters for optional Prometheus `/metrics` export.
#[derive(Debug, Default)]
pub struct AppMetrics {
    pub http_requests_total: AtomicU64,
    pub http_requests_2xx: AtomicU64,
    pub http_requests_3xx: AtomicU64,
    pub http_requests_4xx: AtomicU64,
    pub http_requests_5xx: AtomicU64,
    pub http_rate_limited_total: AtomicU64,
    pub cache_l1_hits: AtomicU64,
    pub cache_l1_misses: AtomicU64,
    pub cache_l2_hits: AtomicU64,
    pub cache_l2_misses: AtomicU64,
    pub ai_streams_started: AtomicU64,
    pub ai_stream_errors: AtomicU64,
}

impl AppMetrics {
    pub fn record_http_status(&self, status_code: u16) {
        self.http_requests_total.fetch_add(1, Ordering::Relaxed);
        match status_code {
            200..=299 => {
                self.http_requests_2xx.fetch_add(1, Ordering::Relaxed);
            }
            300..=399 => {
                self.http_requests_3xx.fetch_add(1, Ordering::Relaxed);
            }
            400..=499 => {
                self.http_requests_4xx.fetch_add(1, Ordering::Relaxed);
                if status_code == 429 {
                    self.http_rate_limited_total.fetch_add(1, Ordering::Relaxed);
                }
            }
            500..=599 => {
                self.http_requests_5xx.fetch_add(1, Ordering::Relaxed);
            }
            _ => {}
        }
    }
}

const SINGLEFLIGHT_CLEANUP_THRESHOLD: usize = 256;
// Kept in sync with `infra::rate_limit::MAX_REGISTERS_PER_WINDOW` (checked by contract_parity.rs).
const MAX_REGISTERS_PER_WINDOW: usize = 15;
const _: () = assert!(MAX_REGISTERS_PER_WINDOW == rate_limit::MAX_REGISTERS_PER_WINDOW);

/// Iteratively estimate the serialized JSON byte footprint of a `serde_json::Value`,
/// short-circuiting as soon as the accumulator exceeds `limit`.
fn exceeds_json_byte_limit(root: &serde_json::Value, limit: usize) -> bool {
    let mut total = 0usize;
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        let delta = match node {
            serde_json::Value::Null => 4,
            serde_json::Value::Bool(b) => {
                if *b {
                    4
                } else {
                    5
                }
            }
            serde_json::Value::Number(_) => 16,
            serde_json::Value::String(s) => s.len().saturating_add(2),
            serde_json::Value::Array(items) => {
                for item in items {
                    stack.push(item);
                }
                items.len().saturating_add(2)
            }
            serde_json::Value::Object(map) => {
                let mut key_bytes = 2usize;
                for (k, v) in map {
                    key_bytes = key_bytes.saturating_add(k.len().saturating_add(4));
                    stack.push(v);
                }
                key_bytes
            }
        };
        total = total.saturating_add(delta);
        if total > limit {
            return true;
        }
    }
    false
}

/// RAII guard that automatically decrements and cleans up per-IP active anonymous AI stream count on drop.
#[derive(Debug)]
pub struct AnonAiIpStreamGuard {
    map: Arc<std::sync::Mutex<HashMap<String, usize>>>,
    ip_key: String,
}

impl Drop for AnonAiIpStreamGuard {
    fn drop(&mut self) {
        let mut guard = self.map.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(count) = guard.get_mut(&self.ip_key) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                guard.remove(&self.ip_key);
            }
        }
    }
}

#[derive(Debug)]
pub enum AiStreamLease {
    Authenticated(OwnedSemaphorePermit),
    Anonymous {
        _global_permit: OwnedSemaphorePermit,
        _ip_guard: AnonAiIpStreamGuard,
    },
}

#[derive(Debug)]
pub struct MemoryCacheEntry {
    pub value: Arc<serde_json::Value>,
    pub expires_at: DateTime<Utc>,
    pub last_access_seq: AtomicU64,
}

impl Clone for MemoryCacheEntry {
    fn clone(&self) -> Self {
        Self {
            value: Arc::clone(&self.value),
            expires_at: self.expires_at,
            last_access_seq: AtomicU64::new(self.last_access_seq.load(Ordering::Relaxed)),
        }
    }
}

#[derive(Debug, Clone)]
pub struct AuthUserCacheEntry {
    pub username: Option<String>,
    pub token_version: i64,
    pub expires_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthCacheLookup {
    Hit {
        username: String,
        token_version: i64,
    },
    /// Monotonic version-floor tombstone written on invalidation (logout / password change)
    /// to prevent concurrent stale reads from backfilling older `token_version` values.
    VersionFloor(i64),
    Miss,
}

pub struct AppState {
    pub db: SqlitePool,
    pub read_db: SqlitePool,
    pub config: AppConfig,
    pub presets: Arc<PresetsFile>,
    pub http_client: reqwest::Client,
    pub icon_http_client: reqwest::Client,
    pub ai_http_client: reqwest::Client,
    pub ai_local_http_client: reqwest::Client,
    pub daily_hot_http_client: reqwest::Client,
    pub argon2_semaphore: Arc<Semaphore>,
    pub ai_stream_semaphore: Arc<Semaphore>,
    pub anon_ai_stream_semaphore: Arc<Semaphore>,
    anon_ai_ip_streams: Arc<std::sync::Mutex<HashMap<String, usize>>>,
    pub memory_cache: RwLock<HashMap<String, MemoryCacheEntry>>,
    pub auth_user_cache: RwLock<HashMap<String, AuthUserCacheEntry>>,
    singleflight_locks: std::sync::Mutex<HashMap<String, Arc<Mutex<()>>>>,
    cache_access_seq: AtomicU64,
    pub auth_rate_limiter: AuthRateLimiter,
    pub share_rate_limiter: ShardedRateLimiter,
    pub proxy_rate_limiter: ShardedRateLimiter,
    pub search_rate_limiter: ShardedRateLimiter,
    pub widget_rate_limiter: ShardedRateLimiter,
    pub ai_rate_limiter: ShardedRateLimiter,
    pub upload_rate_limiter: ShardedRateLimiter,
    pub write_rate_limiter: ShardedRateLimiter,
    pub metrics: Arc<AppMetrics>,
    pub started_at: Instant,
    health_probe_cache: Mutex<Option<(Instant, bool)>>,
    shutdown_tx: watch::Sender<bool>,
    cleanup_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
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

    pub fn new_with_pools(
        db: SqlitePool,
        read_db: SqlitePool,
        config: AppConfig,
        presets: Arc<PresetsFile>,
    ) -> Self {
        let http_client = net_guard::build_general_http_client();
        let icon_http_client = net_guard::build_icon_http_client(5);
        let ai_http_client = net_guard::build_ai_http_client(false);
        let ai_local_http_client =
            net_guard::build_ai_local_http_client(config.ai_allowed_local_hosts.clone());
        let daily_hot_http_client = net_guard::build_daily_hot_http_client();
        let argon2_semaphore = Arc::new(Semaphore::new(config.argon2_max_concurrency.max(1)));
        let ai_stream_semaphore = Arc::new(Semaphore::new(config.max_concurrent_ai_streams.max(1)));
        let anon_ai_stream_semaphore =
            Arc::new(Semaphore::new(MAX_CONCURRENT_ANON_AI_STREAMS.max(1)));
        let (shutdown_tx, _) = watch::channel(false);

        Self {
            db,
            read_db,
            config,
            presets,
            http_client,
            icon_http_client,
            ai_http_client,
            ai_local_http_client,
            daily_hot_http_client,
            argon2_semaphore,
            ai_stream_semaphore,
            anon_ai_stream_semaphore,
            anon_ai_ip_streams: Arc::new(std::sync::Mutex::new(HashMap::new())),
            memory_cache: RwLock::new(HashMap::new()),
            auth_user_cache: RwLock::new(HashMap::new()),
            singleflight_locks: std::sync::Mutex::new(HashMap::new()),
            cache_access_seq: AtomicU64::new(1),
            auth_rate_limiter: AuthRateLimiter::default(),
            share_rate_limiter: ShardedRateLimiter::default(),
            proxy_rate_limiter: ShardedRateLimiter::default(),
            search_rate_limiter: ShardedRateLimiter::default(),
            widget_rate_limiter: ShardedRateLimiter::default(),
            ai_rate_limiter: ShardedRateLimiter::default(),
            upload_rate_limiter: ShardedRateLimiter::default(),
            write_rate_limiter: ShardedRateLimiter::default(),
            metrics: Arc::new(AppMetrics::default()),
            started_at: Instant::now(),
            health_probe_cache: Mutex::new(None),
            shutdown_tx,
            cleanup_task: Mutex::new(None),
        }
    }

    pub fn subscribe_shutdown(&self) -> watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }

    pub async fn register_cleanup_task(&self, handle: tokio::task::JoinHandle<()>) {
        *self.cleanup_task.lock().await = Some(handle);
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

    pub async fn invalidate_health_probe_cache(&self) {
        *self.health_probe_cache.lock().await = None;
    }

    /// Gracefully stop background maintenance tasks (with timeout guard), run `PRAGMA optimize`,
    /// and close read and write SQLite pools in order.
    pub async fn shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
        if let Some(mut handle) = self.cleanup_task.lock().await.take() {
            match tokio::time::timeout(SHUTDOWN_CLEANUP_JOIN_TIMEOUT, &mut handle).await {
                Ok(_) => {}
                Err(_) => {
                    tracing::warn!(
                        timeout_secs = SHUTDOWN_CLEANUP_JOIN_TIMEOUT.as_secs(),
                        "Background cleanup task did not finish within shutdown timeout; aborting"
                    );
                    handle.abort();
                }
            }
        }
        if !self.db.is_closed() {
            if let Err(err) = db::optimize_db(&self.db).await {
                tracing::debug!(error = %err, "PRAGMA optimize during shutdown skipped");
            }
        }
        self.read_db.close().await;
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
                token_version: entry.token_version,
            },
            None => AuthCacheLookup::VersionFloor(entry.token_version),
        }
    }

    pub async fn get_cached_auth_user(&self, user_id: &str) -> Option<(String, i64)> {
        match self.lookup_cached_auth_user(user_id).await {
            AuthCacheLookup::Hit {
                username,
                token_version,
            } => Some((username, token_version)),
            AuthCacheLookup::VersionFloor(_) | AuthCacheLookup::Miss => None,
        }
    }

    /// Monotonically cache `(username, token_version)` for `user_id`.
    /// Rejects stale concurrent backfills where `token_version < existing.token_version`,
    /// returning the effective highest known `token_version`.
    pub async fn set_cached_auth_user(
        &self,
        user_id: String,
        username: String,
        token_version: i64,
    ) -> i64 {
        let now = Instant::now();
        let expires_at = now + AUTH_USER_CACHE_TTL;
        let mut guard = self.auth_user_cache.write().await;

        if let Some(existing) = guard.get(&user_id) {
            if existing.expires_at > now && token_version < existing.token_version {
                return existing.token_version;
            }
        }

        Self::ensure_auth_cache_capacity(&mut guard, &user_id, now);

        guard.insert(
            user_id,
            AuthUserCacheEntry {
                username: Some(username),
                token_version,
                expires_at,
            },
        );
        token_version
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

    pub async fn prune_expired_memory_cache(&self) {
        let now = Utc::now();
        self.memory_cache
            .write()
            .await
            .retain(|_, entry| entry.expires_at > now);
    }

    pub async fn prune_expired_rate_limiters(&self) {
        self.auth_rate_limiter.prune_expired();
        self.share_rate_limiter.prune_expired();
        self.proxy_rate_limiter.prune_expired();
        self.search_rate_limiter.prune_expired();
        self.widget_rate_limiter.prune_expired();
        self.ai_rate_limiter.prune_expired();
        self.upload_rate_limiter.prune_expired();
        self.write_rate_limiter.prune_expired();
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

    pub fn try_acquire_authed_ai_stream(&self) -> Option<AiStreamLease> {
        Arc::clone(&self.ai_stream_semaphore)
            .try_acquire_owned()
            .ok()
            .map(AiStreamLease::Authenticated)
    }

    /// Acquire an isolated anonymous AI concurrency lease:
    /// enforces both `MAX_CONCURRENT_ANON_AI_STREAMS_PER_IP` (2 per normalized IP)
    /// and `MAX_CONCURRENT_ANON_AI_STREAMS` (6 total anonymous requests),
    /// leaving authenticated users' `ai_stream_semaphore` completely untouched.
    pub fn try_acquire_anon_ai_stream(&self, norm_ip: &str) -> Option<AiStreamLease> {
        let ip_guard = {
            let mut map = self
                .anon_ai_ip_streams
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let active = map.get(norm_ip).copied().unwrap_or(0);
            if active >= MAX_CONCURRENT_ANON_AI_STREAMS_PER_IP {
                return None;
            }
            *map.entry(norm_ip.to_string()).or_insert(0) = active + 1;
            AnonAiIpStreamGuard {
                map: Arc::clone(&self.anon_ai_ip_streams),
                ip_key: norm_ip.to_string(),
            }
        };

        let global_permit = Arc::clone(&self.anon_ai_stream_semaphore)
            .try_acquire_owned()
            .ok()?;

        Some(AiStreamLease::Anonymous {
            _global_permit: global_permit,
            _ip_guard: ip_guard,
        })
    }

    pub fn active_anon_ai_streams_for_ip(&self, norm_ip: &str) -> usize {
        self.anon_ai_ip_streams
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(norm_ip)
            .copied()
            .unwrap_or(0)
    }

    pub async fn mem_cache_get(&self, key: &str) -> Option<Arc<serde_json::Value>> {
        let now = Utc::now();
        let guard = self.memory_cache.read().await;
        let entry = guard.get(key).filter(|entry| entry.expires_at > now)?;
        let seq = self.cache_access_seq.fetch_add(1, Ordering::Relaxed);
        entry.last_access_seq.store(seq, Ordering::Relaxed);
        Some(Arc::clone(&entry.value))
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

        let now = Utc::now();
        let clamped_ttl = ttl_secs.clamp(1, MAX_MEMORY_CACHE_TTL_SECS);
        let expires_at = now + ChronoDuration::seconds(clamped_ttl);
        let seq = self.cache_access_seq.fetch_add(1, Ordering::Relaxed);
        let mut guard = self.memory_cache.write().await;

        if !guard.contains_key(&key) && guard.len() >= MAX_MEMORY_CACHE_ENTRIES {
            // Step 1: purge all expired entries
            guard.retain(|_, entry| entry.expires_at > now);

            // Step 2: if still at capacity, evict the least-recently-used entry (smallest last_access_seq)
            while guard.len() >= MAX_MEMORY_CACHE_ENTRIES {
                if let Some(evict_key) = guard
                    .iter()
                    .min_by_key(|(_, entry)| entry.last_access_seq.load(Ordering::Relaxed))
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&evict_key);
                } else {
                    break;
                }
            }
        }

        guard.insert(
            key,
            MemoryCacheEntry {
                value: Arc::new(value),
                expires_at,
                last_access_seq: AtomicU64::new(seq),
            },
        );
    }
}

/// Spawn a background periodic task that purges expired rows from SQLite `cache_entries` & `shares`.
/// Exits immediately when `shutdown_rx` signals `true` or when `AppState` is dropped.
pub fn spawn_cache_cleanup_task(
    weak_state: Weak<AppState>,
    mut shutdown_rx: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(CACHE_CLEANUP_INTERVAL_SECS));
        // First tick fires immediately; skip since init_app_state already ran an initial purge
        ticker.tick().await;

        loop {
            if *shutdown_rx.borrow() {
                break;
            }
            tokio::select! {
                biased;
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        break;
                    }
                    continue;
                }
                _ = ticker.tick() => {}
            }

            if *shutdown_rx.borrow() {
                break;
            }
            let Some(state) = weak_state.upgrade() else {
                break;
            };
            if state.db.is_closed() {
                break;
            }
            state.prune_idle_singleflight_locks();
            state.prune_expired_auth_cache().await;
            state.prune_expired_memory_cache().await;
            state.prune_expired_rate_limiters().await;
            match db::purge_expired_cache(&state.db).await {
                Ok(removed) if removed > 0 => {
                    tracing::debug!(removed, "Purged expired SQLite cache_entries");
                }
                Ok(_) => {}
                Err(err) => {
                    tracing::warn!(error = %err, "Failed to purge expired SQLite cache_entries");
                }
            }
            match db::purge_expired_shares(&state.db).await {
                Ok(removed) if removed > 0 => {
                    tracing::debug!(removed, "Purged expired SQLite shares");
                }
                Ok(_) => {}
                Err(err) => {
                    tracing::warn!(error = %err, "Failed to purge expired SQLite shares");
                }
            }
            match db::cleanup_orphan_uploads(
                &state.db,
                std::path::Path::new(&state.config.upload_dir),
            )
            .await
            {
                Ok(reclaimed) if reclaimed > 0 => {
                    tracing::info!(reclaimed, "Reclaimed orphaned upload records and files");
                }
                Ok(_) => {}
                Err(err) => {
                    tracing::warn!(error = %err, "Failed to cleanup orphaned upload files");
                }
            }
            if let Err(err) = db::optimize_db(&state.db).await {
                tracing::debug!(error = %err, "Periodic PRAGMA optimize failed");
            }
        }
    })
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

        // Zero-copy Arc sharing across reads
        let first_ref = state.mem_cache_get("long-ttl-0").await.unwrap();
        let second_ref = state.mem_cache_get("long-ttl-0").await.unwrap();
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
