use std::{
    collections::{hash_map::RandomState, HashMap, HashSet, VecDeque},
    hash::BuildHasher,
    sync::{Arc, Mutex as StdMutex},
    time::{Duration, Instant},
};

pub const MAX_RATE_LIMIT_KEYS: usize = 65_536;
pub const AUTH_RATE_LIMIT_CAPACITY: usize = 16_384;
pub const PROXY_RATE_LIMIT_CAPACITY: usize = 16_384;
pub const SEARCH_RATE_LIMIT_CAPACITY: usize = 16_384;
pub const WIDGET_RATE_LIMIT_CAPACITY: usize = 16_384;
pub const SHARE_RATE_LIMIT_CAPACITY: usize = 16_384;
pub const UPLOAD_RATE_LIMIT_CAPACITY: usize = 4_096;
pub const WRITE_RATE_LIMIT_CAPACITY: usize = 4_096;
pub const METRICS_RATE_LIMIT_CAPACITY: usize = 4_096;

const LOGIN_WINDOW: Duration = Duration::from_secs(300);
pub const MAX_LOGIN_FAILURES_PER_WINDOW: usize = 10;
pub const MAX_LOGIN_IP_FAILURES_PER_WINDOW: usize = 25;
/// Cross-IP account-level failure ceiling within `LOGIN_WINDOW` to thwart distributed proxy-pool
/// brute-force attacks while minimizing false-positive lockouts on legitimate users.
pub const MAX_LOGIN_GLOBAL_ACCOUNT_FAILURES_PER_WINDOW: usize = 30;
pub const MAX_PASSWORD_FAILURES_PER_WINDOW: usize = 10;
const REGISTER_WINDOW: Duration = Duration::from_secs(60);
pub const MAX_REGISTERS_PER_WINDOW: usize = 15;
const LOGIN_SUCCESS_WINDOW: Duration = Duration::from_secs(60);
pub const AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN: usize = 20;
pub const SHARE_WINDOW: Duration = Duration::from_secs(3600);
pub const MAX_SHARES_PER_WINDOW: usize = 10;

pub const DEFAULT_RATE_LIMIT_SHARDS: usize = 32;
pub const DEFAULT_AUTH_RATE_LIMIT_SHARDS: usize = 16;
const SHARD_EVICT_SCAN_BUDGET: usize = 64;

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

    fn is_expired_at(&self, now: Instant) -> bool {
        self.timestamps
            .last()
            .is_none_or(|&last| now.saturating_duration_since(last) >= self.window)
    }
}

#[derive(Debug, Default)]
struct RateLimitShard {
    buckets: HashMap<Arc<str>, RateLimitBucket>,
    order: VecDeque<Arc<str>>,
}

impl RateLimitShard {
    fn compact_order(&mut self) {
        let mut seen: HashSet<Arc<str>> = HashSet::with_capacity(self.buckets.len());
        let buckets = &self.buckets;
        self.order
            .retain(|k| buckets.contains_key(k.as_ref()) && seen.insert(Arc::clone(k)));
    }

    fn compact_order_if_needed(&mut self) {
        let threshold = self.buckets.len().saturating_mul(2).max(32);
        if self.order.len() > threshold {
            self.compact_order();
        }
    }

    fn remove_bucket(&mut self, key: &str) {
        if self.buckets.remove(key).is_some() {
            if self.order.back().is_some_and(|k| k.as_ref() == key) {
                self.order.pop_back();
            } else {
                self.compact_order_if_needed();
            }
        }
    }

    fn get_or_insert_bucket(
        &mut self,
        key: &str,
        window: Duration,
        max_keys: usize,
        now: Instant,
    ) -> &mut RateLimitBucket {
        if !self.buckets.contains_key(key) {
            self.evict_for_capacity(max_keys, now);
            let shared_key: Arc<str> = Arc::from(key);
            self.order.push_back(Arc::clone(&shared_key));
            self.buckets.insert(
                shared_key,
                RateLimitBucket {
                    window,
                    timestamps: Vec::new(),
                },
            );
        }
        self.buckets.get_mut(key).expect("bucket just ensured")
    }

    fn evict_for_capacity(&mut self, max_keys: usize, now: Instant) {
        if self.buckets.len() < max_keys {
            return;
        }

        // Compact ghost entries first if the queue has accumulated excessive stale keys
        // so bounded eviction budget is never wasted on already-removed keys.
        if self.order.len() > self.buckets.len().saturating_mul(2) {
            self.compact_order();
        }

        // Bounded O(1) incremental sweep: inspect up to SHARD_EVICT_SCAN_BUDGET live buckets
        // (skipping stale ghost entries without burning the live scan budget), purging
        // expired entries and tracking the earliest-expiring active candidate.
        let mut earliest_active: Option<(Arc<str>, Instant)> = None;
        let mut live_scanned = 0usize;
        let max_pops = self.order.len();

        for _ in 0..max_pops {
            if live_scanned >= SHARD_EVICT_SCAN_BUDGET {
                break;
            }
            let Some(candidate_key) = self.order.pop_front() else {
                break;
            };
            match self.buckets.get(candidate_key.as_ref()) {
                None => {
                    // Already removed; discard stale queue entry without consuming live scan budget.
                }
                Some(bucket) if bucket.is_expired_at(now) => {
                    live_scanned += 1;
                    self.buckets.remove(candidate_key.as_ref());
                }
                Some(bucket) => {
                    live_scanned += 1;
                    let exp = bucket.expires_at(now);
                    match &earliest_active {
                        Some((_, best_exp)) if exp >= *best_exp => {}
                        _ => earliest_active = Some((Arc::clone(&candidate_key), exp)),
                    }
                    self.order.push_back(candidate_key);
                }
            }
        }

        if self.buckets.len() >= max_keys {
            if let Some((evict_key, _)) = earliest_active {
                self.remove_bucket(evict_key.as_ref());
            } else if let Some(any_key) = self.buckets.keys().next().cloned() {
                self.remove_bucket(any_key.as_ref());
            }
        }

        self.compact_order_if_needed();
    }

    fn prune_expired_at(&mut self, now: Instant) {
        self.buckets.retain(|_, bucket| {
            let entry_window = bucket.window;
            bucket
                .timestamps
                .retain(|&t| now.saturating_duration_since(t) < entry_window);
            !bucket.timestamps.is_empty()
        });
        self.compact_order();
    }
}

/// High-concurrency sharded sliding-window rate limiter with process-random hashing (`RandomState`)
/// and shared `Arc<str>` keys (single heap allocation shared across bucket map & eviction queue).
/// Partitions keys across independent shards with bounded O(1) capacity eviction per shard,
/// eliminating cross-domain lock contention, hash-flooding shard pinning, and full-map O(N) stalls.
#[derive(Debug)]
pub struct ShardedRateLimiter {
    shards: Vec<StdMutex<RateLimitShard>>,
    hasher: RandomState,
    max_keys_per_shard: usize,
}

impl Default for ShardedRateLimiter {
    fn default() -> Self {
        Self::new(DEFAULT_RATE_LIMIT_SHARDS, PROXY_RATE_LIMIT_CAPACITY)
    }
}

impl ShardedRateLimiter {
    pub fn new(shard_count: usize, total_capacity: usize) -> Self {
        let count = shard_count.max(1);
        let max_keys_per_shard = total_capacity.div_ceil(count).max(1);
        let shards = (0..count)
            .map(|_| StdMutex::new(RateLimitShard::default()))
            .collect();
        Self {
            shards,
            hasher: RandomState::new(),
            max_keys_per_shard,
        }
    }

    fn shard_index(&self, key: &str) -> usize {
        (self.hasher.hash_one(key) as usize) % self.shards.len()
    }

    pub fn check_allowed(&self, key: &str, window: Duration, max_attempts: usize) -> bool {
        if max_attempts == 0 {
            return false;
        }
        let now = Instant::now();
        let shard_idx = self.shard_index(key);
        let mut shard = self.shards[shard_idx]
            .lock()
            .unwrap_or_else(|e| e.into_inner());

        if let Some(bucket) = shard.buckets.get_mut(key) {
            bucket
                .timestamps
                .retain(|&t| now.saturating_duration_since(t) < window);
            if bucket.timestamps.len() >= max_attempts {
                return false;
            }
            if bucket.timestamps.is_empty() {
                shard.remove_bucket(key);
            }
        }
        true
    }

    pub fn record_event(&self, key: &str, window: Duration) {
        let now = Instant::now();
        let shard_idx = self.shard_index(key);
        let mut shard = self.shards[shard_idx]
            .lock()
            .unwrap_or_else(|e| e.into_inner());

        let bucket = shard.get_or_insert_bucket(key, window, self.max_keys_per_shard, now);
        bucket
            .timestamps
            .retain(|&t| now.saturating_duration_since(t) < window);
        bucket.window = window;
        bucket.timestamps.push(now);
    }

    /// Atomically check budget and reserve one timestamp slot, returning the reserved `Instant`
    /// token so callers can roll back the reservation via [`Self::rollback_slot`] on success/error.
    pub fn try_reserve_slot(
        &self,
        key: &str,
        window: Duration,
        max_attempts: usize,
    ) -> Option<Instant> {
        if max_attempts == 0 {
            return None;
        }
        let now = Instant::now();
        let shard_idx = self.shard_index(key);
        let mut shard = self.shards[shard_idx]
            .lock()
            .unwrap_or_else(|e| e.into_inner());

        let bucket = shard.get_or_insert_bucket(key, window, self.max_keys_per_shard, now);
        bucket
            .timestamps
            .retain(|&t| now.saturating_duration_since(t) < window);
        bucket.window = window;

        if bucket.timestamps.len() >= max_attempts {
            return None;
        }
        bucket.timestamps.push(now);
        Some(now)
    }

    /// Roll back a single previously reserved slot token (e.g. when authentication succeeds or
    /// aborts due to a transient backend/semaphore error).
    pub fn rollback_slot(&self, key: &str, token: Instant) {
        let shard_idx = self.shard_index(key);
        let mut shard = self.shards[shard_idx]
            .lock()
            .unwrap_or_else(|e| e.into_inner());

        let should_remove = if let Some(bucket) = shard.buckets.get_mut(key) {
            if let Some(pos) = bucket.timestamps.iter().rposition(|&t| t == token) {
                bucket.timestamps.remove(pos);
            }
            bucket.timestamps.is_empty()
        } else {
            false
        };
        if should_remove {
            shard.remove_bucket(key);
        }
    }

    pub fn check_and_record(&self, key: &str, window: Duration, max_attempts: usize) -> bool {
        self.try_reserve_slot(key, window, max_attempts).is_some()
    }

    pub fn remove(&self, key: &str) {
        let shard_idx = self.shard_index(key);
        let mut shard = self.shards[shard_idx]
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        shard.remove_bucket(key);
    }

    pub fn contains_key(&self, key: &str) -> bool {
        let shard_idx = self.shard_index(key);
        let shard = self.shards[shard_idx]
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        shard.buckets.contains_key(key)
    }

    pub fn prune_expired(&self) {
        let now = Instant::now();
        for shard_lock in &self.shards {
            let mut shard = shard_lock.lock().unwrap_or_else(|e| e.into_inner());
            shard.prune_expired_at(now);
        }
    }

    pub fn len(&self) -> usize {
        self.shards
            .iter()
            .map(|s| s.lock().unwrap_or_else(|e| e.into_inner()).buckets.len())
            .sum()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn shard_count(&self) -> usize {
        self.shards.len()
    }

    pub fn max_capacity(&self) -> usize {
        self.max_keys_per_shard.saturating_mul(self.shards.len())
    }

    /// Total length of internal eviction-order queues across all shards (for diagnostics & tests).
    pub fn order_queue_len(&self) -> usize {
        self.shards
            .iter()
            .map(|s| s.lock().unwrap_or_else(|e| e.into_inner()).order.len())
            .sum()
    }
}

/// RAII guard for a pre-reserved login attempt slot (eliminates concurrent Argon2id brute-force TOCTOU).
///
/// - Call [`Self::commit_failure`] on invalid credentials so the reserved IP, `(IP, account)`,
///   and cross-IP global-account slots remain recorded.
/// - Call [`Self::commit_success`] on valid credentials to roll back the IP & global-account slots
///   and clear per-`(IP, account)` failures.
/// - If dropped without committing (e.g. DB error, Argon2 semaphore timeout, or task cancellation),
///   all reserved slots are rolled back automatically.
pub struct LoginAttemptGuard<'a> {
    limiter: &'a AuthRateLimiter,
    client_ip: String,
    acct_key: String,
    global_acct_key: String,
    ip_token: Instant,
    acct_token: Instant,
    global_acct_token: Instant,
    user_id_global_key: Option<String>,
    user_id_global_token: Option<Instant>,
    committed: bool,
}

impl<'a> LoginAttemptGuard<'a> {
    /// Attach and enforce a cross-IP global failure bucket keyed by canonical `user.id`
    /// after resolving `UserRow`, preventing username + email dual-entrypoint budget doubling.
    pub fn attach_user_id(&mut self, user_id: &str) -> bool {
        let key = format!("login_uid:{user_id}");
        let Some(token) = self.limiter.login_global_account_failures.try_reserve_slot(
            &key,
            LOGIN_WINDOW,
            MAX_LOGIN_GLOBAL_ACCOUNT_FAILURES_PER_WINDOW,
        ) else {
            return false;
        };
        self.user_id_global_key = Some(key);
        self.user_id_global_token = Some(token);
        true
    }

    /// Keep the pre-reserved failure slots recorded on failed authentication.
    pub fn commit_failure(mut self) {
        self.committed = true;
    }

    /// Roll back the pre-reserved IP & global-account slots and clear per-`(IP, account)` failure history on success.
    pub fn commit_success(mut self) {
        self.committed = true;
        self.limiter
            .login_ip_failures
            .rollback_slot(&self.client_ip, self.ip_token);
        self.limiter
            .login_global_account_failures
            .rollback_slot(&self.global_acct_key, self.global_acct_token);
        if let (Some(uid_key), Some(uid_tok)) =
            (&self.user_id_global_key, self.user_id_global_token)
        {
            self.limiter
                .login_global_account_failures
                .rollback_slot(uid_key, uid_tok);
        }
        self.limiter.login_failures.remove(&self.acct_key);
    }
}

impl Drop for LoginAttemptGuard<'_> {
    fn drop(&mut self) {
        if !self.committed {
            self.limiter
                .login_ip_failures
                .rollback_slot(&self.client_ip, self.ip_token);
            self.limiter
                .login_failures
                .rollback_slot(&self.acct_key, self.acct_token);
            self.limiter
                .login_global_account_failures
                .rollback_slot(&self.global_acct_key, self.global_acct_token);
            if let (Some(uid_key), Some(uid_tok)) =
                (&self.user_id_global_key, self.user_id_global_token)
            {
                self.limiter
                    .login_global_account_failures
                    .rollback_slot(uid_key, uid_tok);
            }
        }
    }
}

/// RAII guard for a pre-reserved password-verification attempt slot (`update_password` / `delete_me`).
pub struct PasswordAttemptGuard<'a> {
    limiter: &'a AuthRateLimiter,
    ip_key: String,
    user_key: String,
    ip_token: Instant,
    user_token: Instant,
    committed: bool,
}

impl<'a> PasswordAttemptGuard<'a> {
    /// Keep the pre-reserved failure slots recorded on wrong current password.
    pub fn commit_failure(mut self) {
        self.committed = true;
    }

    /// Roll back the IP slot and clear per-user failure history on successful password verification.
    pub fn commit_success(mut self) {
        self.committed = true;
        self.limiter
            .password_failures
            .rollback_slot(&self.ip_key, self.ip_token);
        self.limiter.password_failures.remove(&self.user_key);
    }
}

impl Drop for PasswordAttemptGuard<'_> {
    fn drop(&mut self) {
        if !self.committed {
            self.limiter
                .password_failures
                .rollback_slot(&self.ip_key, self.ip_token);
            self.limiter
                .password_failures
                .rollback_slot(&self.user_key, self.user_token);
        }
    }
}

/// Sharded, low-contention authentication rate limiter built directly on [`ShardedRateLimiter`].
/// Enforces three login failure dimensions:
/// 1. per-IP (`MAX_LOGIN_IP_FAILURES_PER_WINDOW = 25`),
/// 2. per-`(IP, account)` (`MAX_LOGIN_FAILURES_PER_WINDOW = 10`),
/// 3. cross-IP account-only (`MAX_LOGIN_GLOBAL_ACCOUNT_FAILURES_PER_WINDOW = 30`) against proxy-pool attacks.
#[derive(Debug)]
pub struct AuthRateLimiter {
    login_ip_failures: ShardedRateLimiter,
    login_failures: ShardedRateLimiter,
    login_global_account_failures: ShardedRateLimiter,
    login_successes: ShardedRateLimiter,
    password_failures: ShardedRateLimiter,
    register_attempts: ShardedRateLimiter,
}

impl Default for AuthRateLimiter {
    fn default() -> Self {
        Self::new(DEFAULT_AUTH_RATE_LIMIT_SHARDS, AUTH_RATE_LIMIT_CAPACITY)
    }
}

impl AuthRateLimiter {
    pub fn new(shard_count: usize, total_capacity: usize) -> Self {
        Self {
            login_ip_failures: ShardedRateLimiter::new(shard_count, total_capacity),
            login_failures: ShardedRateLimiter::new(shard_count, total_capacity),
            login_global_account_failures: ShardedRateLimiter::new(shard_count, total_capacity),
            login_successes: ShardedRateLimiter::new(shard_count, total_capacity),
            password_failures: ShardedRateLimiter::new(shard_count, total_capacity),
            register_attempts: ShardedRateLimiter::new(shard_count, total_capacity),
        }
    }

    fn login_account_key(client_ip: &str, account: &str) -> String {
        format!("login:{client_ip}:{}", account.trim().to_ascii_lowercase())
    }

    fn login_global_account_key(account: &str) -> String {
        format!("login_acct:{}", account.trim().to_ascii_lowercase())
    }

    /// Atomically pre-reserve IP, `(IP, account)`, and cross-IP global-account attempt slots
    /// BEFORE Argon2id runs, defeating both concurrent TOCTOU bursts and distributed proxy-pool brute-force.
    pub fn try_reserve_login_attempt(
        &self,
        client_ip: &str,
        account: &str,
    ) -> Option<LoginAttemptGuard<'_>> {
        let ip_token = self.login_ip_failures.try_reserve_slot(
            client_ip,
            LOGIN_WINDOW,
            MAX_LOGIN_IP_FAILURES_PER_WINDOW,
        )?;
        let acct_key = Self::login_account_key(client_ip, account);
        let Some(acct_token) = self.login_failures.try_reserve_slot(
            &acct_key,
            LOGIN_WINDOW,
            MAX_LOGIN_FAILURES_PER_WINDOW,
        ) else {
            self.login_ip_failures.rollback_slot(client_ip, ip_token);
            return None;
        };
        let global_acct_key = Self::login_global_account_key(account);
        let Some(global_acct_token) = self.login_global_account_failures.try_reserve_slot(
            &global_acct_key,
            LOGIN_WINDOW,
            MAX_LOGIN_GLOBAL_ACCOUNT_FAILURES_PER_WINDOW,
        ) else {
            self.login_failures.rollback_slot(&acct_key, acct_token);
            self.login_ip_failures.rollback_slot(client_ip, ip_token);
            return None;
        };

        Some(LoginAttemptGuard {
            limiter: self,
            client_ip: client_ip.to_string(),
            acct_key,
            global_acct_key,
            ip_token,
            acct_token,
            global_acct_token,
            user_id_global_key: None,
            user_id_global_token: None,
            committed: false,
        })
    }

    /// Atomically pre-reserve both IP and user password-verification attempt slots BEFORE Argon2id runs.
    pub fn try_reserve_password_attempt(
        &self,
        user_id: &str,
        client_ip: &str,
    ) -> Option<PasswordAttemptGuard<'_>> {
        let ip_key = format!("pw_ip:{client_ip}");
        let user_key = format!("pw_user:{user_id}");
        let ip_token = self.password_failures.try_reserve_slot(
            &ip_key,
            LOGIN_WINDOW,
            MAX_LOGIN_IP_FAILURES_PER_WINDOW,
        )?;
        let Some(user_token) = self.password_failures.try_reserve_slot(
            &user_key,
            LOGIN_WINDOW,
            MAX_PASSWORD_FAILURES_PER_WINDOW,
        ) else {
            self.password_failures.rollback_slot(&ip_key, ip_token);
            return None;
        };

        Some(PasswordAttemptGuard {
            limiter: self,
            ip_key,
            user_key,
            ip_token,
            user_token,
            committed: false,
        })
    }

    /// Tri-dimension login check: enforces per-IP, per-`(IP, account)`, and cross-IP global-account budgets.
    pub fn check_login_ip_and_account(&self, client_ip: &str, account: &str) -> bool {
        let ip_ok = self.login_ip_failures.check_allowed(
            client_ip,
            LOGIN_WINDOW,
            MAX_LOGIN_IP_FAILURES_PER_WINDOW,
        );
        let acct_key = Self::login_account_key(client_ip, account);
        let acct_ok = self.login_failures.check_allowed(
            &acct_key,
            LOGIN_WINDOW,
            MAX_LOGIN_FAILURES_PER_WINDOW,
        );
        let global_acct_key = Self::login_global_account_key(account);
        let global_ok = self.login_global_account_failures.check_allowed(
            &global_acct_key,
            LOGIN_WINDOW,
            MAX_LOGIN_GLOBAL_ACCOUNT_FAILURES_PER_WINDOW,
        );
        ip_ok && acct_ok && global_ok
    }

    pub fn record_login_ip_and_account_failure(&self, client_ip: &str, account: &str) {
        self.login_ip_failures.record_event(client_ip, LOGIN_WINDOW);
        let acct_key = Self::login_account_key(client_ip, account);
        self.login_failures.record_event(&acct_key, LOGIN_WINDOW);
        let global_acct_key = Self::login_global_account_key(account);
        self.login_global_account_failures
            .record_event(&global_acct_key, LOGIN_WINDOW);
    }

    /// Clear per-(IP, account) failures on successful login without resetting per-IP failure budget.
    pub fn clear_login_account_failures(&self, client_ip: &str, account: &str) {
        let acct_key = Self::login_account_key(client_ip, account);
        self.login_failures.remove(&acct_key);
    }

    pub fn check_password_change_allowed(&self, user_id: &str, client_ip: &str) -> bool {
        let ip_key = format!("pw_ip:{client_ip}");
        let user_key = format!("pw_user:{user_id}");
        let ip_ok = self.password_failures.check_allowed(
            &ip_key,
            LOGIN_WINDOW,
            MAX_LOGIN_IP_FAILURES_PER_WINDOW,
        );
        let user_ok = self.password_failures.check_allowed(
            &user_key,
            LOGIN_WINDOW,
            MAX_PASSWORD_FAILURES_PER_WINDOW,
        );
        ip_ok && user_ok
    }

    pub fn record_password_change_failure(&self, user_id: &str, client_ip: &str) {
        self.password_failures
            .record_event(&format!("pw_ip:{client_ip}"), LOGIN_WINDOW);
        self.password_failures
            .record_event(&format!("pw_user:{user_id}"), LOGIN_WINDOW);
    }

    pub fn clear_password_change_failures(&self, user_id: &str) {
        self.password_failures.remove(&format!("pw_user:{user_id}"));
    }

    pub fn check_login_allowed(&self, key: &str) -> bool {
        self.login_failures
            .check_allowed(key, LOGIN_WINDOW, MAX_LOGIN_FAILURES_PER_WINDOW)
    }

    pub fn record_login_failure(&self, key: String) {
        self.login_failures.record_event(&key, LOGIN_WINDOW);
    }

    pub fn clear_login_failures(&self, key: &str) {
        self.login_failures.remove(key);
    }

    pub fn check_and_record_register(&self, key: String) -> bool {
        self.register_attempts
            .check_and_record(&key, REGISTER_WINDOW, MAX_REGISTERS_PER_WINDOW)
    }

    /// Enforce per-user successful login issuance rate limit (`AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN` / min)
    /// so compromised credentials cannot flood `user_sessions` or churn JWTs unboundedly.
    pub fn check_and_record_login_success(&self, user_id: &str) -> bool {
        let key = format!("login_ok:{user_id}");
        self.login_successes.check_and_record(
            &key,
            LOGIN_SUCCESS_WINDOW,
            AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN,
        )
    }

    pub fn prune_expired(&self) {
        self.login_ip_failures.prune_expired();
        self.login_failures.prune_expired();
        self.login_global_account_failures.prune_expired();
        self.login_successes.prune_expired();
        self.password_failures.prune_expired();
        self.register_attempts.prune_expired();
    }

    pub fn has_login_failure_entry(&self, client_ip: &str, account: &str) -> bool {
        let acct_key = Self::login_account_key(client_ip, account);
        self.login_failures.contains_key(&acct_key)
    }

    pub fn login_failure_keys_len(&self) -> usize {
        self.login_failures.len()
    }

    /// Total active tracked keys across all authentication rate-limit buckets.
    pub fn total_keys_len(&self) -> usize {
        self.login_ip_failures.len()
            + self.login_failures.len()
            + self.login_global_account_failures.len()
            + self.login_successes.len()
            + self.password_failures.len()
            + self.register_attempts.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sharded_rate_limiter_enforces_limits_and_bounds_capacity() {
        let limiter = ShardedRateLimiter::new(8, 32); // 4 keys per shard
        assert_eq!(limiter.shard_count(), 8);

        for _ in 0..3 {
            assert!(limiter.check_and_record("upload:user:u1", Duration::from_secs(60), 3));
        }
        assert!(!limiter.check_and_record("upload:user:u1", Duration::from_secs(60), 3));
        assert!(limiter.check_and_record("upload:user:u2", Duration::from_secs(60), 3));

        // Fill well beyond capacity to ensure bounded per-shard eviction never panics or exceeds cap
        for i in 0..200 {
            assert!(limiter.check_and_record(
                &format!("flood:key:{i}"),
                Duration::from_secs(60),
                10
            ));
        }
        assert!(
            limiter.len() <= 32,
            "sharded limiter must enforce total capacity bound (got {})",
            limiter.len()
        );
    }

    #[tokio::test]
    async fn test_sharded_rate_limiter_prunes_expired_entries() {
        let limiter = ShardedRateLimiter::new(4, 64);
        assert!(limiter.check_and_record("k1", Duration::from_millis(10), 1));
        assert!(!limiter.check_and_record("k1", Duration::from_millis(10), 1));
        assert!(limiter.check_and_record("k2", Duration::from_secs(60), 1));
        assert_eq!(limiter.len(), 2);

        tokio::time::sleep(Duration::from_millis(25)).await;
        limiter.prune_expired();

        assert_eq!(limiter.len(), 1);
        assert!(limiter.check_and_record("k1", Duration::from_millis(10), 1));
        assert!(!limiter.check_and_record("k2", Duration::from_secs(60), 1));
    }

    #[tokio::test]
    async fn test_sharded_rate_limiter_per_entry_window_isolation() {
        let limiter = ShardedRateLimiter::new(4, 64);

        assert!(limiter.check_and_record("long_window:1.2.3.4", Duration::from_secs(3600), 2));
        assert!(limiter.check_and_record("long_window:1.2.3.4", Duration::from_secs(3600), 2));
        assert!(!limiter.check_and_record("long_window:1.2.3.4", Duration::from_secs(3600), 2));

        for idx in 0..64 {
            assert!(limiter.check_and_record(
                &format!("short_window:{idx}"),
                Duration::from_millis(5),
                10,
            ));
        }

        tokio::time::sleep(Duration::from_millis(20)).await;
        limiter.prune_expired();

        assert!(
            !limiter.check_and_record("long_window:1.2.3.4", Duration::from_secs(3600), 2),
            "active 1-hour bucket must survive pruning of expired 5ms entries"
        );
        assert_eq!(limiter.len(), 1);
    }

    #[test]
    fn test_auth_attempt_reservation_blocks_concurrent_burst_and_rolls_back_on_drop_or_success() {
        let limiter = AuthRateLimiter::default();
        let ip = "198.51.100.77";
        let acct = "alice";

        // Hold 10 concurrent in-flight login guards simultaneously -> 11th is immediately rejected!
        let mut guards = Vec::new();
        for _ in 0..MAX_LOGIN_FAILURES_PER_WINDOW {
            guards.push(
                limiter
                    .try_reserve_login_attempt(ip, acct)
                    .expect("within per-account burst budget"),
            );
        }
        assert!(
            limiter.try_reserve_login_attempt(ip, acct).is_none(),
            "11th concurrent login attempt must be rejected before Argon2id runs"
        );

        // Dropping 1 uncommitted guard (simulating transient DB/semaphore error) releases its slot
        drop(guards.pop());
        let retry_guard = limiter
            .try_reserve_login_attempt(ip, acct)
            .expect("slot returned on uncommitted drop");
        retry_guard.commit_failure();

        // Commit remaining 9 as failures -> account is now at 10 failures (still blocked)
        for g in guards {
            g.commit_failure();
        }
        assert!(limiter.try_reserve_login_attempt(ip, acct).is_none());

        // Separate account on same IP can succeed and does not burn IP quota on success
        let ok_guard = limiter
            .try_reserve_login_attempt(ip, "bob")
            .expect("bob allowed on same IP");
        ok_guard.commit_success();
        assert!(!limiter.has_login_failure_entry(ip, "bob"));
    }

    #[test]
    fn test_cross_ip_global_account_limit_blocks_distributed_proxy_pool_attack() {
        let limiter = AuthRateLimiter::default();
        let victim = "victim_account";

        // 30 distinct IPs each fail once against `victim_account`
        for idx in 0..MAX_LOGIN_GLOBAL_ACCOUNT_FAILURES_PER_WINDOW {
            let ip = format!("203.0.113.{}", idx + 1);
            let guard = limiter
                .try_reserve_login_attempt(&ip, victim)
                .expect("within cross-IP global account threshold");
            guard.commit_failure();
        }

        // 31st distinct IP targeting the same victim MUST be blocked by cross-IP account cap
        assert!(
            limiter
                .try_reserve_login_attempt("198.51.100.200", victim)
                .is_none(),
            "distributed brute force across rotating IPs must hit global account cap"
        );
        // Unrelated account on that 31st IP is still unaffected
        let other = limiter
            .try_reserve_login_attempt("198.51.100.200", "unrelated_user")
            .expect("unrelated account unaffected");
        other.commit_success();
    }
}
