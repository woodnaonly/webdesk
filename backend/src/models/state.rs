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
use tokio::sync::{Mutex, OwnedSemaphorePermit, RwLock, Semaphore};

use crate::{config::AppConfig, db, net_guard, seed};

use super::presets::PresetsFile;

pub const MAX_MEMORY_CACHE_ENTRIES: usize = 2048;
pub const MAX_MEMORY_CACHE_TTL_SECS: i64 = 900; // 15-minute max TTL in memory cache (longer TTLs persist in SQLite)
pub const CACHE_CLEANUP_INTERVAL_SECS: u64 = 10 * 60; // Purge expired SQLite cache every 10 minutes
pub const MAX_AUTH_USER_CACHE_ENTRIES: usize = 2048;
pub const AUTH_USER_CACHE_TTL: Duration = Duration::from_secs(45);
pub const MAX_CONCURRENT_ANON_AI_STREAMS: usize = 6;
pub const MAX_CONCURRENT_ANON_AI_STREAMS_PER_IP: usize = 2;
pub const ARGON2_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(5);

const SINGLEFLIGHT_CLEANUP_THRESHOLD: usize = 256;
pub const MAX_RATE_LIMIT_KEYS: usize = 65_536;
const LOGIN_WINDOW: Duration = Duration::from_secs(300);
pub const MAX_LOGIN_FAILURES_PER_WINDOW: usize = 10;
pub const MAX_LOGIN_IP_FAILURES_PER_WINDOW: usize = 25;
pub const MAX_PASSWORD_FAILURES_PER_WINDOW: usize = 10;
const REGISTER_WINDOW: Duration = Duration::from_secs(60);
const MAX_REGISTERS_PER_WINDOW: usize = 15;
pub const SHARE_WINDOW: Duration = Duration::from_secs(3600);
pub const MAX_SHARES_PER_WINDOW: usize = 10;

fn check_bucket_allowed(
    map: &mut HashMap<String, Vec<Instant>>,
    key: &str,
    window: Duration,
    max_failures: usize,
    now: Instant,
) -> bool {
    if let Some(timestamps) = map.get_mut(key) {
        timestamps.retain(|&t| now.saturating_duration_since(t) < window);
        if timestamps.len() >= max_failures {
            return false;
        }
        if timestamps.is_empty() {
            map.remove(key);
        }
    }
    true
}

fn record_bucket_event(
    map: &mut HashMap<String, Vec<Instant>>,
    key: String,
    window: Duration,
    now: Instant,
) {
    if !map.contains_key(&key) && map.len() >= MAX_RATE_LIMIT_KEYS {
        prune_instant_map(map, window, now);
        if map.len() >= MAX_RATE_LIMIT_KEYS {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, list)| list.last().copied().unwrap_or(now))
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
    }
    let list = map.entry(key).or_default();
    list.retain(|&t| now.saturating_duration_since(t) < window);
    list.push(now);
}

fn prune_instant_map(map: &mut HashMap<String, Vec<Instant>>, window: Duration, now: Instant) {
    map.retain(|_, list| {
        list.retain(|&t| now.saturating_duration_since(t) < window);
        !list.is_empty()
    });
}

#[derive(Debug, Default)]
pub struct AuthRateLimiter {
    login_ip_failures: HashMap<String, Vec<Instant>>,
    login_failures: HashMap<String, Vec<Instant>>,
    password_failures: HashMap<String, Vec<Instant>>,
    register_attempts: HashMap<String, Vec<Instant>>,
}

impl AuthRateLimiter {
    fn login_account_key(client_ip: &str, account: &str) -> String {
        format!("login:{client_ip}:{}", account.trim().to_ascii_lowercase())
    }

    /// Dual-dimension login check: enforces both per-IP failure budget (prevents random-account
    /// cache eviction bypass) and per-(IP, account) failure budget.
    pub fn check_login_ip_and_account(&mut self, client_ip: &str, account: &str) -> bool {
        let now = Instant::now();
        let ip_ok = check_bucket_allowed(
            &mut self.login_ip_failures,
            client_ip,
            LOGIN_WINDOW,
            MAX_LOGIN_IP_FAILURES_PER_WINDOW,
            now,
        );
        let acct_key = Self::login_account_key(client_ip, account);
        let acct_ok = check_bucket_allowed(
            &mut self.login_failures,
            &acct_key,
            LOGIN_WINDOW,
            MAX_LOGIN_FAILURES_PER_WINDOW,
            now,
        );
        ip_ok && acct_ok
    }

    pub fn record_login_ip_and_account_failure(&mut self, client_ip: &str, account: &str) {
        let now = Instant::now();
        record_bucket_event(
            &mut self.login_ip_failures,
            client_ip.to_string(),
            LOGIN_WINDOW,
            now,
        );
        record_bucket_event(
            &mut self.login_failures,
            Self::login_account_key(client_ip, account),
            LOGIN_WINDOW,
            now,
        );
    }

    /// Clear per-(IP, account) failures on successful login without resetting per-IP failure budget.
    pub fn clear_login_account_failures(&mut self, client_ip: &str, account: &str) {
        let acct_key = Self::login_account_key(client_ip, account);
        self.login_failures.remove(&acct_key);
    }

    pub fn check_password_change_allowed(&mut self, user_id: &str, client_ip: &str) -> bool {
        let now = Instant::now();
        let ip_key = format!("pw_ip:{client_ip}");
        let user_key = format!("pw_user:{user_id}");
        let ip_ok = check_bucket_allowed(
            &mut self.password_failures,
            &ip_key,
            LOGIN_WINDOW,
            MAX_LOGIN_IP_FAILURES_PER_WINDOW,
            now,
        );
        let user_ok = check_bucket_allowed(
            &mut self.password_failures,
            &user_key,
            LOGIN_WINDOW,
            MAX_PASSWORD_FAILURES_PER_WINDOW,
            now,
        );
        ip_ok && user_ok
    }

    pub fn record_password_change_failure(&mut self, user_id: &str, client_ip: &str) {
        let now = Instant::now();
        record_bucket_event(
            &mut self.password_failures,
            format!("pw_ip:{client_ip}"),
            LOGIN_WINDOW,
            now,
        );
        record_bucket_event(
            &mut self.password_failures,
            format!("pw_user:{user_id}"),
            LOGIN_WINDOW,
            now,
        );
    }

    pub fn clear_password_change_failures(&mut self, user_id: &str) {
        self.password_failures.remove(&format!("pw_user:{user_id}"));
    }

    pub fn check_login_allowed(&mut self, key: &str) -> bool {
        check_bucket_allowed(
            &mut self.login_failures,
            key,
            LOGIN_WINDOW,
            MAX_LOGIN_FAILURES_PER_WINDOW,
            Instant::now(),
        )
    }

    pub fn record_login_failure(&mut self, key: String) {
        record_bucket_event(&mut self.login_failures, key, LOGIN_WINDOW, Instant::now());
    }

    pub fn clear_login_failures(&mut self, key: &str) {
        self.login_failures.remove(key);
    }

    pub fn check_and_record_register(&mut self, key: String) -> bool {
        let now = Instant::now();
        if !self.register_attempts.contains_key(&key)
            && self.register_attempts.len() >= MAX_RATE_LIMIT_KEYS
        {
            prune_instant_map(&mut self.register_attempts, REGISTER_WINDOW, now);
            if self.register_attempts.len() >= MAX_RATE_LIMIT_KEYS {
                if let Some(oldest_key) = self
                    .register_attempts
                    .iter()
                    .min_by_key(|(_, list)| list.last().copied().unwrap_or(now))
                    .map(|(k, _)| k.clone())
                {
                    self.register_attempts.remove(&oldest_key);
                }
            }
        }

        let list = self.register_attempts.entry(key).or_default();
        list.retain(|&t| now.saturating_duration_since(t) < REGISTER_WINDOW);
        if list.len() >= MAX_REGISTERS_PER_WINDOW {
            return false;
        }
        list.push(now);
        true
    }

    pub fn prune_expired(&mut self) {
        let now = Instant::now();
        prune_instant_map(&mut self.login_ip_failures, LOGIN_WINDOW, now);
        prune_instant_map(&mut self.login_failures, LOGIN_WINDOW, now);
        prune_instant_map(&mut self.password_failures, LOGIN_WINDOW, now);
        prune_instant_map(&mut self.register_attempts, REGISTER_WINDOW, now);
    }

    pub fn has_login_failure_entry(&self, client_ip: &str, account: &str) -> bool {
        let acct_key = Self::login_account_key(client_ip, account);
        self.login_failures.contains_key(&acct_key)
    }

    pub fn login_failure_keys_len(&self) -> usize {
        self.login_failures.len()
    }
}

#[derive(Debug, Clone)]
struct RateLimitBucket {
    window: Duration,
    timestamps: Vec<Instant>,
}

impl RateLimitBucket {
    fn expires_at(&self, fallback_now: Instant) -> Instant {
        self.timestamps
            .last()
            .and_then(|&last| last.checked_add(self.window))
            .unwrap_or(fallback_now)
    }
}

#[derive(Debug, Default)]
pub struct ShareRateLimiter {
    by_prefix: HashMap<String, HashMap<String, RateLimitBucket>>,
    total_len: usize,
}

impl ShareRateLimiter {
    fn extract_prefix(key: &str) -> &str {
        key.split(':').next().unwrap_or("default")
    }

    pub fn prune_expired(&mut self) {
        self.prune_expired_at(Instant::now());
    }

    fn prune_expired_at(&mut self, now: Instant) {
        let mut remaining = 0usize;
        self.by_prefix.retain(|_, submap| {
            submap.retain(|_, bucket| {
                let entry_window = bucket.window;
                bucket
                    .timestamps
                    .retain(|&t| now.saturating_duration_since(t) < entry_window);
                !bucket.timestamps.is_empty()
            });
            remaining += submap.len();
            !submap.is_empty()
        });
        self.total_len = remaining;
    }

    pub fn len(&self) -> usize {
        self.total_len
    }

    pub fn is_empty(&self) -> bool {
        self.total_len == 0
    }

    pub fn check_and_record_with_window(
        &mut self,
        key: String,
        window: Duration,
        max_attempts: usize,
    ) -> bool {
        let now = Instant::now();
        let prefix = Self::extract_prefix(&key).to_string();
        let already_exists = self
            .by_prefix
            .get(&prefix)
            .is_some_and(|sub| sub.contains_key(&key));

        if !already_exists && self.total_len >= MAX_RATE_LIMIT_KEYS {
            // Prune each entry using its OWN recorded window so short-window callers never wipe long-window buckets!
            self.prune_expired_at(now);
            if self.total_len >= MAX_RATE_LIMIT_KEYS {
                // Prefix-isolated eviction: evict from the prefix sub-map occupying the most slots so noisy
                // endpoints (e.g. `search_suggest`) can NEVER evict active `ai_chat` or `share` buckets.
                if let Some(largest_prefix) = self
                    .by_prefix
                    .iter()
                    .max_by_key(|(_, sub)| sub.len())
                    .map(|(p, _)| p.clone())
                {
                    if let Some(sub) = self.by_prefix.get_mut(&largest_prefix) {
                        if let Some(earliest_expiring_key) = sub
                            .iter()
                            .min_by_key(|(_, bucket)| bucket.expires_at(now))
                            .map(|(k, _)| k.clone())
                        {
                            if sub.remove(&earliest_expiring_key).is_some() {
                                self.total_len = self.total_len.saturating_sub(1);
                            }
                        }
                        if sub.is_empty() {
                            self.by_prefix.remove(&largest_prefix);
                        }
                    }
                }
            }
        }

        let submap = self.by_prefix.entry(prefix).or_default();
        if !submap.contains_key(&key) {
            self.total_len += 1;
        }
        let bucket = submap.entry(key).or_insert_with(|| RateLimitBucket {
            window,
            timestamps: Vec::new(),
        });
        let retain_window = bucket.window.max(window);
        bucket.window = retain_window;
        bucket
            .timestamps
            .retain(|&t| now.saturating_duration_since(t) < window);
        bucket.window = window;
        if bucket.timestamps.len() >= max_attempts {
            return false;
        }
        bucket.timestamps.push(now);
        true
    }

    pub fn check_and_record(&mut self, key: String) -> bool {
        self.check_and_record_with_window(key, SHARE_WINDOW, MAX_SHARES_PER_WINDOW)
    }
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
    pub value: serde_json::Value,
    pub expires_at: DateTime<Utc>,
    pub last_access_seq: AtomicU64,
}

impl Clone for MemoryCacheEntry {
    fn clone(&self) -> Self {
        Self {
            value: self.value.clone(),
            expires_at: self.expires_at,
            last_access_seq: AtomicU64::new(self.last_access_seq.load(Ordering::Relaxed)),
        }
    }
}

#[derive(Debug, Clone)]
pub struct AuthUserCacheEntry {
    pub username: String,
    pub token_version: i64,
    pub expires_at: Instant,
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
    pub auth_rate_limiter: Mutex<AuthRateLimiter>,
    pub share_rate_limiter: Mutex<ShareRateLimiter>,
    pub proxy_rate_limiter: Mutex<ShareRateLimiter>,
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
        let ai_local_http_client = net_guard::build_ai_http_client(true);
        let daily_hot_http_client = net_guard::build_ai_http_client(true);
        let argon2_semaphore = Arc::new(Semaphore::new(config.argon2_max_concurrency.max(1)));
        let ai_stream_semaphore = Arc::new(Semaphore::new(config.max_concurrent_ai_streams.max(1)));
        let anon_ai_stream_semaphore =
            Arc::new(Semaphore::new(MAX_CONCURRENT_ANON_AI_STREAMS.max(1)));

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
            auth_rate_limiter: Mutex::new(AuthRateLimiter::default()),
            share_rate_limiter: Mutex::new(ShareRateLimiter::default()),
            proxy_rate_limiter: Mutex::new(ShareRateLimiter::default()),
        }
    }

    pub async fn get_cached_auth_user(&self, user_id: &str) -> Option<(String, i64)> {
        let now = Instant::now();
        let guard = self.auth_user_cache.read().await;
        let entry = guard.get(user_id)?;
        if entry.expires_at > now {
            Some((entry.username.clone(), entry.token_version))
        } else {
            None
        }
    }

    pub async fn set_cached_auth_user(
        &self,
        user_id: String,
        username: String,
        token_version: i64,
    ) {
        let now = Instant::now();
        let expires_at = now + AUTH_USER_CACHE_TTL;
        let mut guard = self.auth_user_cache.write().await;

        if !guard.contains_key(&user_id) && guard.len() >= MAX_AUTH_USER_CACHE_ENTRIES {
            guard.retain(|_, entry| entry.expires_at > now);
            while guard.len() >= MAX_AUTH_USER_CACHE_ENTRIES {
                if let Some(evict_key) = guard
                    .iter()
                    .min_by_key(|(_, entry)| entry.expires_at)
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&evict_key);
                } else {
                    break;
                }
            }
        }

        guard.insert(
            user_id,
            AuthUserCacheEntry {
                username,
                token_version,
                expires_at,
            },
        );
    }

    pub async fn invalidate_auth_cache(&self, user_id: &str) {
        self.auth_user_cache.write().await.remove(user_id);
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
        self.auth_rate_limiter.lock().await.prune_expired();
        self.share_rate_limiter.lock().await.prune_expired();
        self.proxy_rate_limiter.lock().await.prune_expired();
    }

    /// Acquire a per-key async Mutex for coalescing concurrent upstream cache-miss requests (Singleflight).
    /// Automatically prunes idle entries that have no external strong `Arc` references.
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
        map.insert(key.to_string(), Arc::clone(&lock));
        lock
    }

    pub fn prune_idle_singleflight_locks(&self) {
        let mut map = self
            .singleflight_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.retain(|_, lock| Arc::strong_count(lock) > 1);
    }

    pub async fn check_rate_limit(
        &self,
        key: String,
        window: Duration,
        max_attempts: usize,
    ) -> bool {
        self.proxy_rate_limiter
            .lock()
            .await
            .check_and_record_with_window(key, window, max_attempts)
    }

    pub fn try_acquire_authed_ai_stream(&self) -> Option<AiStreamLease> {
        Arc::clone(&self.ai_stream_semaphore)
            .try_acquire_owned()
            .ok()
            .map(AiStreamLease::Authenticated)
    }

    /// Acquire an isolated anonymous AI SSE stream lease:
    /// enforces both `MAX_CONCURRENT_ANON_AI_STREAMS_PER_IP` (2 per normalized IP)
    /// and `MAX_CONCURRENT_ANON_AI_STREAMS` (6 total anonymous streams),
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

    pub async fn mem_cache_get(&self, key: &str) -> Option<serde_json::Value> {
        let now = Utc::now();
        let guard = self.memory_cache.read().await;
        let entry = guard.get(key).filter(|entry| entry.expires_at > now)?;
        let seq = self.cache_access_seq.fetch_add(1, Ordering::Relaxed);
        entry.last_access_seq.store(seq, Ordering::Relaxed);
        Some(entry.value.clone())
    }

    pub async fn mem_cache_set(&self, key: String, value: serde_json::Value, ttl_secs: i64) {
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
                value,
                expires_at,
                last_access_seq: AtomicU64::new(seq),
            },
        );
    }
}

/// Spawn a background periodic task that purges expired rows from SQLite `cache_entries`.
/// Holds only a `Weak<AppState>` so the task exits automatically when `AppState` is dropped.
pub fn spawn_cache_cleanup_task(weak_state: Weak<AppState>) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(CACHE_CLEANUP_INTERVAL_SECS));
        // First tick fires immediately; skip since init_app_state already ran an initial purge
        ticker.tick().await;

        loop {
            ticker.tick().await;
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
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn test_memory_cache_clamps_ttl_and_evicts_true_lru_instead_of_short_ttl() {
        let pool = db::init_db("sqlite::memory:").await.unwrap();
        let state = AppState::new_with_presets(
            pool,
            AppConfig::default(),
            Arc::new(PresetsFile::default()),
        );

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
            state.mem_cache_get("short-ttl-1").await,
            Some(json!({"idx": 1}))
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
            state.mem_cache_get("short-ttl-1").await,
            Some(json!({"idx": 1})),
            "recently accessed short-TTL entry must survive"
        );
        assert_eq!(
            state.mem_cache_get("new-hot-entry").await,
            Some(json!({"hot": true}))
        );
    }

    #[test]
    fn test_dual_dimension_auth_rate_limiter_blocks_random_account_eviction_bypass() {
        let mut limiter = AuthRateLimiter::default();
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
    async fn test_auth_user_cache_and_singleflight_cleanup() {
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
    }

    #[tokio::test]
    async fn test_share_rate_limiter_per_entry_window_isolation_and_periodic_cleanup() {
        let mut limiter = ShareRateLimiter::default();

        // Exhaust a 1-hour bucket (max 2)
        assert!(limiter.check_and_record_with_window(
            "long_window:1.2.3.4".to_string(),
            Duration::from_secs(3600),
            2,
        ));
        assert!(limiter.check_and_record_with_window(
            "long_window:1.2.3.4".to_string(),
            Duration::from_secs(3600),
            2,
        ));
        assert!(!limiter.check_and_record_with_window(
            "long_window:1.2.3.4".to_string(),
            Duration::from_secs(3600),
            2,
        ));

        // Fill up to MAX_RATE_LIMIT_KEYS with short-window (5ms) entries
        for idx in 1..MAX_RATE_LIMIT_KEYS {
            assert!(limiter.check_and_record_with_window(
                format!("short_window:{idx}"),
                Duration::from_millis(5),
                10,
            ));
        }
        assert_eq!(limiter.len(), MAX_RATE_LIMIT_KEYS);

        // Wait 15ms so all 5ms entries expire, while the 3600s entry is STILL active!
        tokio::time::sleep(Duration::from_millis(15)).await;

        // Trigger capacity check with another short-window caller (5ms):
        // MUST purge the expired 5ms entries using their own 5ms window, while preserving `long_window:1.2.3.4`!
        assert!(limiter.check_and_record_with_window(
            "short_window:trigger".to_string(),
            Duration::from_millis(5),
            10,
        ));

        // Long-window entry MUST STILL be rate-limited (not cross-window wiped)!
        assert!(
            !limiter.check_and_record_with_window(
                "long_window:1.2.3.4".to_string(),
                Duration::from_secs(3600),
                2,
            ),
            "long-window rate limit entry must survive short-window eviction sweep"
        );

        tokio::time::sleep(Duration::from_millis(15)).await;
        limiter.prune_expired();
        assert_eq!(
            limiter.len(),
            1,
            "only the active 1-hour entry should remain after prune_expired"
        );
    }
}
