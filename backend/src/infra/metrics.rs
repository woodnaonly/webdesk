use std::sync::atomic::{AtomicU64, Ordering};

/// Lightweight zero-dependency atomic metrics counters for optional Prometheus `/metrics` export.
#[derive(Debug, Default)]
pub struct AppMetrics {
    pub http_requests_total: AtomicU64,
    pub http_requests_2xx: AtomicU64,
    pub http_requests_3xx: AtomicU64,
    pub http_requests_4xx: AtomicU64,
    pub http_requests_5xx: AtomicU64,
    pub http_rate_limited_total: AtomicU64,
    pub auth_login_success_total: AtomicU64,
    pub auth_login_failure_total: AtomicU64,
    pub cache_l1_hits: AtomicU64,
    pub cache_l1_misses: AtomicU64,
    pub cache_l2_hits: AtomicU64,
    pub cache_l2_misses: AtomicU64,
}

impl AppMetrics {
    pub fn record_auth_login_success(&self) {
        self.auth_login_success_total
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn record_auth_login_failure(&self) {
        self.auth_login_failure_total
            .fetch_add(1, Ordering::Relaxed);
    }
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
